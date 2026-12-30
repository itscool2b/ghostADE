//! bzip2, read only. A few tools still publish their macOS and Linux builds as `.tar.bz2`, and the
//! format is small and has not changed since the nineties, so it is read here instead of through
//! another library.
//!
//! What it reads was checked against a checksum before, and it is still read as if anybody had
//! written it: every length is held to its limit, a block's own checksum and the whole stream's
//! must match, and the output comes a block at a time, so whoever reads decides when it is enough.

use std::io::{self, BufRead, Read};

const BLOCK: u64 = 0x3141_5926_5359;
const END: u64 = 0x1772_4538_5090;
/// Symbols decoded with one table before the next selector names another.
const GROUP: usize = 50;
const LONGEST_CODE: usize = 20;

fn bad() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "not a sound bzip2 stream")
}

/// The stream's bits, the highest of each byte first.
struct Bits<R> {
    from: R,
    held: u64,
    count: u32,
}

impl<R: BufRead> Bits<R> {
    fn take(&mut self, wanted: u32) -> io::Result<u32> {
        while self.count < wanted {
            let byte = *self
                .from
                .fill_buf()?
                .first()
                .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?;
            self.from.consume(1);
            self.held = (self.held << 8) | u64::from(byte);
            self.count += 8;
        }
        self.count -= wanted;
        let taken = (self.held >> self.count) & ((1u64 << wanted) - 1);
        u32::try_from(taken).map_err(|_| bad())
    }

    fn bit(&mut self) -> io::Result<bool> {
        Ok(self.take(1)? == 1)
    }

    /// Drops what is left of the byte the last bit came from.
    fn align(&mut self) {
        self.count -= self.count % 8;
    }

    /// Whether another whole byte follows.
    fn more(&mut self) -> io::Result<bool> {
        Ok(self.count >= 8 || !self.from.fill_buf()?.is_empty())
    }
}

/// One canonical code: how many symbols each length has, and the symbols in the code's order.
struct Code {
    counts: [u32; LONGEST_CODE + 1],
    symbols: Vec<u16>,
}

impl Code {
    fn new(lengths: &[u8]) -> io::Result<Code> {
        let mut counts = [0u32; LONGEST_CODE + 1];
        for length in lengths {
            counts[usize::from(*length)] += 1;
        }
        // More codes of one length than that length has room for name nothing.
        let mut room = 1u32;
        for count in &counts[1..] {
            room = (room << 1).checked_sub(*count).ok_or_else(bad)?;
        }
        let mut symbols = Vec::with_capacity(lengths.len());
        for length in 1..=LONGEST_CODE {
            for (symbol, own) in lengths.iter().enumerate() {
                if usize::from(*own) == length {
                    symbols.push(u16::try_from(symbol).map_err(|_| bad())?);
                }
            }
        }
        Ok(Code { counts, symbols })
    }

    fn next<R: BufRead>(&self, bits: &mut Bits<R>) -> io::Result<usize> {
        let (mut code, mut first, mut index) = (0u32, 0u32, 0u32);
        for count in &self.counts[1..] {
            code |= bits.take(1)?;
            if let Some(place) = code.checked_sub(first).filter(|place| place < count) {
                return self
                    .symbols
                    .get((index + place) as usize)
                    .map(|symbol| usize::from(*symbol))
                    .ok_or_else(bad);
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err(bad())
    }
}

/// The format's own checksum: the usual polynomial, the highest bit first.
#[derive(Clone, Copy)]
struct Crc(u32);

impl Crc {
    const TABLE: [u32; 256] = {
        let mut table = [0u32; 256];
        let mut at = 0;
        while at < 256 {
            let mut value = (at as u32) << 24;
            let mut bit = 0;
            while bit < 8 {
                value = if value & 0x8000_0000 != 0 {
                    (value << 1) ^ 0x04c1_1db7
                } else {
                    value << 1
                };
                bit += 1;
            }
            table[at] = value;
            at += 1;
        }
        table
    };

    fn of(bytes: &[u8]) -> u32 {
        let mut value = u32::MAX;
        for byte in bytes {
            let at = (value >> 24) as u8 ^ byte;
            value = (value << 8) ^ Crc::TABLE[usize::from(at)];
        }
        !value
    }
}

/// Reads a bzip2 file as what it holds. Files written as several streams, one after another, read
/// as one.
pub(crate) struct Bunzip<R> {
    bits: Bits<R>,
    /// The most one block of this stream holds before its runs are written out.
    block: usize,
    checksum: Crc,
    /// What the last block held, and how much of it was handed on.
    out: Vec<u8>,
    given: usize,
    state: State,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Header,
    Blocks,
    Done,
}

impl<R: BufRead> Bunzip<R> {
    pub(crate) fn new(from: R) -> Bunzip<R> {
        Bunzip {
            bits: Bits {
                from,
                held: 0,
                count: 0,
            },
            block: 0,
            checksum: Crc(0),
            out: Vec::new(),
            given: 0,
            state: State::Header,
        }
    }

    /// Fills `out` with the next block; leaves it empty at the end.
    fn advance(&mut self) -> io::Result<()> {
        self.out.clear();
        self.given = 0;
        while self.out.is_empty() {
            match self.state {
                State::Done => return Ok(()),
                State::Header => self.header()?,
                State::Blocks => {
                    let mark =
                        u64::from(self.bits.take(24)?) << 24 | u64::from(self.bits.take(24)?);
                    match mark {
                        BLOCK => self.decode()?,
                        END => {
                            if self.bits.take(32)? != self.checksum.0 {
                                return Err(bad());
                            }
                            self.bits.align();
                            self.state = if self.bits.more()? {
                                State::Header
                            } else {
                                State::Done
                            };
                        }
                        _ => return Err(bad()),
                    }
                }
            }
        }
        Ok(())
    }

    fn header(&mut self) -> io::Result<()> {
        if self.bits.take(24)? != u32::from_be_bytes([0, b'B', b'Z', b'h']) {
            return Err(bad());
        }
        let level = self.bits.take(8)?.checked_sub(u32::from(b'0'));
        self.block = match level {
            Some(level @ 1..=9) => level as usize * 100_000,
            _ => return Err(bad()),
        };
        self.checksum = Crc(0);
        self.state = State::Blocks;
        Ok(())
    }

    fn decode(&mut self) -> io::Result<()> {
        let expected = self.bits.take(32)?;
        // Blocks shuffled on purpose, which nothing has written since 1999.
        if self.bits.bit()? {
            return Err(bad());
        }
        let origin = self.bits.take(24)? as usize;
        let used = self.used_bytes()?;
        // The bytes that occur, a run in two kinds, and the end of the block; the first of the
        // bytes needs no symbol, because a run says it.
        let alphabet = used.len() + 2;
        let tables = self.bits.take(3)? as usize;
        let selected = self.bits.take(15)? as usize;
        if !(2..=6).contains(&tables) || selected == 0 {
            return Err(bad());
        }
        let selectors = self.selectors(tables, selected)?;
        let mut codes = Vec::with_capacity(tables);
        for _ in 0..tables {
            codes.push(self.code(alphabet)?);
        }
        let mut block = self.symbols(used, alphabet, &selectors, &codes)?;
        self.unsort(&mut block, origin)?;
        let found = Crc::of(&self.out);
        if found != expected {
            return Err(bad());
        }
        self.checksum = Crc(self.checksum.0.rotate_left(1) ^ found);
        Ok(())
    }

    /// The bytes that occur in the block, lowest first.
    fn used_bytes(&mut self) -> io::Result<Vec<u8>> {
        let mut used = Vec::with_capacity(256);
        let sixteens = self.bits.take(16)?;
        for high in 0..16u8 {
            if sixteens & (0x8000 >> high) == 0 {
                continue;
            }
            let present = self.bits.take(16)?;
            used.extend(
                (0..16u8)
                    .filter(|low| present & (0x8000 >> low) != 0)
                    .map(|low| high << 4 | low),
            );
        }
        if used.is_empty() {
            return Err(bad());
        }
        Ok(used)
    }

    /// Which table each group of symbols uses.
    fn selectors(&mut self, tables: usize, count: usize) -> io::Result<Vec<usize>> {
        let mut recent: Vec<usize> = (0..tables).collect();
        let mut selectors = Vec::with_capacity(count);
        for _ in 0..count {
            let mut place = 0;
            while self.bits.bit()? {
                place += 1;
                if place >= tables {
                    return Err(bad());
                }
            }
            recent[..=place].rotate_right(1);
            selectors.push(recent[0]);
        }
        Ok(selectors)
    }

    fn code(&mut self, alphabet: usize) -> io::Result<Code> {
        let mut length = self.bits.take(5)?;
        let mut lengths = Vec::with_capacity(alphabet);
        for _ in 0..alphabet {
            loop {
                if !(1..=LONGEST_CODE as u32).contains(&length) {
                    return Err(bad());
                }
                if !self.bits.bit()? {
                    break;
                }
                length = if self.bits.bit()? {
                    length - 1
                } else {
                    length + 1
                };
            }
            lengths.push(u8::try_from(length).map_err(|_| bad())?);
        }
        Code::new(&lengths)
    }

    /// The block as its sorted column of bytes, one to an entry.
    fn symbols(
        &mut self,
        mut recent: Vec<u8>,
        alphabet: usize,
        selectors: &[usize],
        codes: &[Code],
    ) -> io::Result<Vec<u32>> {
        let mut block: Vec<u32> = Vec::new();
        let (mut run, mut weight) = (0usize, 1usize);
        for selector in selectors {
            let code = codes.get(*selector).ok_or_else(bad)?;
            for _ in 0..GROUP {
                let symbol = code.next(&mut self.bits)?;
                if symbol < 2 {
                    run += weight << symbol;
                    weight <<= 1;
                    if run > self.block {
                        return Err(bad());
                    }
                    continue;
                }
                if run > 0 {
                    if block.len() + run > self.block {
                        return Err(bad());
                    }
                    block.resize(block.len() + run, u32::from(recent[0]));
                    (run, weight) = (0, 1);
                }
                if symbol == alphabet - 1 {
                    return Ok(block);
                }
                if block.len() >= self.block {
                    return Err(bad());
                }
                recent.get_mut(..symbol).ok_or_else(bad)?.rotate_right(1);
                block.push(u32::from(recent[0]));
            }
        }
        // The symbols ran out before the block said it ends.
        Err(bad())
    }

    /// Puts the bytes back in their order, and writes the runs of four and more out.
    fn unsort(&mut self, block: &mut [u32], origin: usize) -> io::Result<()> {
        if origin >= block.len() {
            return Err(bad());
        }
        let mut starts = [0usize; 256];
        for byte in block.iter() {
            starts[*byte as usize] += 1;
        }
        let mut sum = 0;
        for start in &mut starts {
            let count = *start;
            *start = sum;
            sum += count;
        }
        // Each entry keeps its byte in the low eight bits and where the next one is above them;
        // a block holds at most 900,000 bytes, so both fit.
        for at in 0..block.len() {
            let byte = (block[at] & 0xff) as usize;
            block[starts[byte]] |= u32::try_from(at).map_err(|_| bad())? << 8;
            starts[byte] += 1;
        }
        let mut at = (block[origin] >> 8) as usize;
        let (mut last, mut same) = (None, 0u8);
        for _ in 0..block.len() {
            let entry = block[at];
            at = (entry >> 8) as usize;
            let byte = (entry & 0xff) as u8;
            if same == 4 {
                // After four of one byte comes how many more of it there are.
                if let Some(last) = last {
                    self.out.resize(self.out.len() + usize::from(byte), last);
                }
                (last, same) = (None, 0);
                continue;
            }
            same = if last == Some(byte) { same + 1 } else { 1 };
            last = Some(byte);
            self.out.push(byte);
        }
        Ok(())
    }
}

impl<R: BufRead> Read for Bunzip<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        if self.given == self.out.len() {
            self.advance()?;
        }
        let left = &self.out[self.given..];
        let taken = left.len().min(buffer.len());
        buffer[..taken].copy_from_slice(&left[..taken]);
        self.given += taken;
        Ok(taken)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Files the reference program wrote (bzip2 1.0.8), and what they hold.
    fn unpacked(bytes: &[u8]) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        Bunzip::new(bytes).read_to_end(&mut out)?;
        Ok(out)
    }

    /// 260,000 bytes that no compressor finds dull: three blocks at the smallest size.
    fn long() -> Vec<u8> {
        let mut state = 0x2545_f491u32;
        let mut text = Vec::new();
        while text.len() < 260_000 {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            match state % 7 {
                0 => text.extend(std::iter::repeat_n(b'a' + (state >> 8 & 3) as u8, 300)),
                1 => text.extend_from_slice(b"a line of words that comes again and again\n"),
                2 => text.extend(std::iter::repeat_n(0u8, 4)),
                _ => text.extend_from_slice(&[(state >> 24) as u8 & 0x1f, 0xff, b'\n']),
            }
        }
        text.truncate(260_000);
        text
    }

    #[test]
    fn what_the_reference_program_wrote_reads_back() {
        assert_eq!(
            unpacked(include_bytes!("../fixtures/words.bz2")).unwrap(),
            b"Ghost reads this, and this, and this.\n"
        );
        assert_eq!(
            unpacked(include_bytes!("../fixtures/empty.bz2")).unwrap(),
            b""
        );
        assert!(unpacked(include_bytes!("../fixtures/long.bz2")).unwrap() == long());
    }

    #[test]
    fn several_streams_in_one_file_read_as_one() {
        let words = include_bytes!("../fixtures/words.bz2");
        let mut twice = words.to_vec();
        twice.extend_from_slice(include_bytes!("../fixtures/empty.bz2"));
        twice.extend_from_slice(words);
        assert_eq!(
            unpacked(&twice).unwrap(),
            b"Ghost reads this, and this, and this.\nGhost reads this, and this, and this.\n"
        );
    }

    #[test]
    fn a_damaged_or_cut_stream_is_an_error_and_never_a_panic() {
        let words = include_bytes!("../fixtures/words.bz2");
        for end in 0..words.len() {
            assert!(unpacked(&words[..end]).is_err() || end == 0, "cut at {end}");
        }
        assert!(unpacked(b"").is_err());
        assert!(unpacked(b"BZh0").is_err());
        assert!(unpacked(b"not bzip2 at all").is_err());
        // Every bit of a small file turned over, one at a time: what it holds is never handed on
        // as if it were right.
        for at in 0..words.len() * 8 {
            let mut damaged = words.to_vec();
            damaged[at / 8] ^= 0x80 >> (at % 8);
            if let Ok(out) = unpacked(&damaged) {
                assert_eq!(out, b"Ghost reads this, and this, and this.\n", "bit {at}");
            }
        }
    }
}
