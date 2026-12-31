//! Whether a program that called Ghost on this computer is one an agent runs.
//!
//! The local door answers any program of its person's. What a chat's own agent may do through it
//! is less than what the person may (docs/command.md, "Who may do what"), so the door asks who is
//! at the other end: the system knows which process holds a connection, and [`crate::tree`] knows
//! which processes are an agent's.
//!
//! What this cannot see: a program that left its agent's tree on purpose (a daemon of its own
//! session on macOS and Linux, a job another program started for it). That is why it is one of two
//! signs, and never the only thing that stands between an agent and its person's rights.

use std::io;
use std::net::{Ipv4Addr, SocketAddrV4};

use crate::control::ProcessControl;
use crate::tree::Snapshot;

/// The two ends of a connection Ghost accepted on this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ends {
    /// Where it was accepted.
    pub here: SocketAddrV4,
    /// The caller's own end.
    pub there: SocketAddrV4,
}

/// Which of `trees` the caller runs in, by its place in the list; `None` when it runs in none of
/// them. An error: the system does not say who the caller is (it is gone, or belongs to another
/// user), so nobody knows. Blocking.
pub fn caller(ends: Ends, trees: &[ProcessControl]) -> io::Result<Option<usize>> {
    if trees.is_empty() {
        return Ok(None);
    }
    let holder = holder(ends)?;
    let snapshot = Snapshot::take()?;
    Ok(trees
        .iter()
        .position(|tree| holder.iter().any(|pid| snapshot.holds(tree, *pid))))
}

/// The processes that hold the caller's end of the connection: one, or a few that share it.
fn holder(ends: Ends) -> io::Result<Vec<u32>> {
    let found = system::holder(ends)?;
    if found.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "nobody holds the other end of this connection",
        ));
    }
    Ok(found)
}

/// An address and a port as `/proc/net/tcp` writes them: the address as the computer holds it, the
/// port in plain hexadecimal.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn in_proc(end: SocketAddrV4) -> String {
    let held = |ip: Ipv4Addr| u32::from_ne_bytes(ip.octets());
    format!("{:08X}:{:04X}", held(*end.ip()), end.port())
}

/// The inode of the caller's socket, from `/proc/net/tcp`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn socket_in(table: &str, ends: Ends) -> Option<u64> {
    let (theirs, ours) = (in_proc(ends.there), in_proc(ends.here));
    table.lines().skip(1).find_map(|line| {
        let mut parts = line.split_ascii_whitespace();
        let (local, remote) = (parts.nth(1)?, parts.next()?);
        if local != theirs || remote != ours {
            return None;
        }
        // state, queues, timer, retransmits, user, timeout, inode.
        let inode: u64 = parts.nth(6)?.parse().ok()?;
        // A socket whose program is gone has none.
        (inode != 0).then_some(inode)
    })
}

/// Read both directed socket names. Ghost can hold both ends, and a local port alone does
/// not distinguish connections to different destinations.
#[cfg(any(test, target_os = "macos"))]
fn listed(lsof: &str, own: u32, ends: Ends) -> Vec<u32> {
    let accepted = format!("{}->{}", ends.here, ends.there);
    let calling = format!("{}->{}", ends.there, ends.here);
    let mut pid = None;
    let mut ours = false;
    let mut callers = Vec::new();
    for line in lsof.lines() {
        if let Some(process) = line.strip_prefix('p') {
            pid = process.parse::<u32>().ok().filter(|id| *id != 0);
        } else if let (Some(id), Some(name)) = (pid, line.strip_prefix('n')) {
            let name = name.strip_suffix(" (ESTABLISHED)").unwrap_or(name);
            if id == own && name == accepted {
                ours = true;
            } else if name == calling {
                callers.push(id);
            }
        }
    }
    if ours { callers } else { Vec::new() }
}

#[cfg(windows)]
#[allow(
    unsafe_code,
    reason = "the table of connections with their processes needs a Win32 binding"
)]
mod system {
    use std::io;
    use std::mem::{offset_of, size_of};

    use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR, WIN32_ERROR};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        TCP_TABLE_OWNER_PID_CONNECTIONS,
    };
    use windows::Win32::Networking::WinSock::AF_INET;

    use super::Ends;

    pub(super) fn holder(ends: Ends) -> io::Result<Vec<u32>> {
        let address = |ip: std::net::Ipv4Addr| u32::from_ne_bytes(ip.octets());
        // A port stands in the low half, in the order it is sent.
        let port = |stored: u32| u16::from_be(stored as u16);
        Ok(rows()?
            .iter()
            .filter(|row| {
                row.dwLocalAddr == address(*ends.there.ip())
                    && port(row.dwLocalPort) == ends.there.port()
                    && row.dwRemoteAddr == address(*ends.here.ip())
                    && port(row.dwRemotePort) == ends.here.port()
                    && row.dwOwningPid != 0
            })
            .map(|row| row.dwOwningPid)
            .collect())
    }

    /// Every IPv4 connection with the process that holds it.
    fn rows() -> io::Result<Vec<MIB_TCPROW_OWNER_PID>> {
        // Connections come and go between the two calls, so the room asked for may be too little.
        let mut bytes = 64 * 1024_u32;
        for _ in 0..8 {
            let mut table = vec![0_u32; (bytes as usize).div_ceil(size_of::<u32>())];
            // SAFETY: `table` is `bytes` long at least and aligned for the DWORDs the table is made
            // of; `bytes` says how long, and receives how much was needed.
            let code = unsafe {
                GetExtendedTcpTable(
                    Some(table.as_mut_ptr().cast()),
                    &mut bytes,
                    false,
                    u32::from(AF_INET.0),
                    TCP_TABLE_OWNER_PID_CONNECTIONS,
                    0,
                )
            };
            match WIN32_ERROR(code) {
                NO_ERROR => {}
                ERROR_INSUFFICIENT_BUFFER => {
                    bytes = bytes.saturating_add(16 * 1024);
                    continue;
                }
                error => return Err(io::Error::from_raw_os_error(error.0 as i32)),
            }
            let first = offset_of!(MIB_TCPTABLE_OWNER_PID, table);
            let room = (table.len() * size_of::<u32>()).saturating_sub(first)
                / size_of::<MIB_TCPROW_OWNER_PID>();
            let count = (table[0] as usize).min(room);
            // SAFETY: the call wrote the number of rows and then the rows, which are DWORDs only;
            // `count` of them lie inside `table`.
            let rows = unsafe {
                std::slice::from_raw_parts(
                    table
                        .as_ptr()
                        .cast::<u8>()
                        .add(first)
                        .cast::<MIB_TCPROW_OWNER_PID>(),
                    count,
                )
            };
            return Ok(rows.to_vec());
        }
        Err(io::Error::other("the list of connections kept growing"))
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::io;

    use super::{Ends, socket_in};

    pub(super) fn holder(ends: Ends) -> io::Result<Vec<u32>> {
        let Some(inode) = socket_in(&std::fs::read_to_string("/proc/net/tcp")?, ends) else {
            return Ok(Vec::new());
        };
        let socket = format!("socket:[{inode}]");
        let mut found = Vec::new();
        for process in std::fs::read_dir("/proc")?.flatten() {
            let Some(pid) = process
                .file_name()
                .to_str()
                .and_then(|name| name.parse::<u32>().ok())
            else {
                continue;
            };
            // Another user's process does not show what it holds, and one that just ended is gone.
            let Ok(open) = std::fs::read_dir(process.path().join("fd")) else {
                continue;
            };
            if open.flatten().any(|file| {
                std::fs::read_link(file.path())
                    .is_ok_and(|target| target.as_os_str() == socket.as_str())
            }) {
                found.push(pid);
            }
        }
        Ok(found)
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::io;
    use std::process::{Command, Stdio};

    use super::{Ends, listed};

    pub(super) fn holder(ends: Ends) -> io::Result<Vec<u32>> {
        // The caller's own port names the connection; `-nP` keeps it from asking for names.
        let out = Command::new("/usr/sbin/lsof")
            .args(["-nP", "-a", "-sTCP:ESTABLISHED", "-Fpn"])
            .arg(format!("-iTCP@{}:{}", ends.there.ip(), ends.there.port()))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()?;
        Ok(listed(
            &String::from_utf8_lossy(&out.stdout),
            std::process::id(),
            ends,
        ))
    }
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
mod system {
    use std::io;

    pub(super) fn holder(_: super::Ends) -> io::Result<Vec<u32>> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ends(here: u16, there: u16) -> Ends {
        Ends {
            here: SocketAddrV4::new(Ipv4Addr::LOCALHOST, here),
            there: SocketAddrV4::new(Ipv4Addr::LOCALHOST, there),
        }
    }

    #[cfg(target_endian = "little")]
    #[test]
    fn a_callers_socket_is_its_own_end_and_not_ghosts() {
        // 40001 is 9C41, 5000 is 1388.
        let table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1388 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0
   1: 0100007F:1388 0100007F:9C41 01 00000000:00000000 00:00000000 00000000  1000        0 222 1 0 20 4 30 10 -1
   2: 0100007F:9C41 0100007F:1388 01 00000000:00000000 00:00000000 00000000  1000        0 333 1 0 20 4 30 10 -1
   3: 0100007F:9C42 0100007F:1388 06 00000000:00000000 03:00001770 00000000     0        0 0 3 0
";
        assert_eq!(socket_in(table, ends(5000, 40001)), Some(333));
        assert_eq!(socket_in(table, ends(5000, 40002)), None, "it closed");
        assert_eq!(socket_in(table, ends(5000, 40003)), None);
        assert_eq!(socket_in(table, ends(5001, 40001)), None);
        assert_eq!(socket_in("", ends(5000, 40001)), None);
    }

    #[test]
    fn a_local_caller_may_be_ghost_itself_or_another_process() {
        let pair = ends(5000, 40001);
        let own = "p70\nf10\nn127.0.0.1:5000->127.0.0.1:40001\n";
        let client = "f11\nn127.0.0.1:40001->127.0.0.1:5000\n";
        assert_eq!(listed(&format!("{own}{client}"), 70, pair), [70]);
        assert_eq!(listed(&format!("p81\n{client}{own}"), 70, pair), [81]);
        let shared = format!("{own}p81\n{client}p90\n{client}");
        assert_eq!(listed(&shared, 70, pair), [81, 90]);
    }

    #[test]
    fn a_missing_end_or_another_connection_says_nothing() {
        let pair = ends(5000, 40001);
        let own = "p70\nn127.0.0.1:5000->127.0.0.1:40001\n";
        let client = "p81\nn127.0.0.1:40001->127.0.0.1:5000\n";
        assert!(listed(own, 70, pair).is_empty());
        assert!(listed(client, 70, pair).is_empty());
        assert!(listed(&format!("{own}{client}"), 99, pair).is_empty());
        let other = client.replace(":5000", ":5001");
        assert!(listed(&format!("{own}{other}"), 70, pair).is_empty());
        assert!(listed("", 70, pair).is_empty());
    }
}
