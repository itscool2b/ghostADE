//! What may load in the page of another computer, what leaves it for the person's own browser, and
//! what a pairing link is.

use ghost_remote::{crypto::decode, plan::room_tag};
use tauri::Url;

/// The remote page's path on Ghost's website, as it answers with and without the last slash.
const PATH: &str = "/remote";
/// The mark of a page inside Ghost's window, in its address. The page believes it only together
/// with the object Ghost puts in it (`bridge.js`), so an ordinary browser opened at this address is
/// an ordinary browser.
const MARK: (&str, &str) = ("in", "ghost");
/// The longest address handed to the person's browser.
const OUTSIDE_LIMIT: usize = 8 * 1024;
/// The longest text looked through for a pairing link: a link is about 110 characters.
const PASTED_LIMIT: usize = 4 * 1024;

/// The website this Ghost belongs to: the one place these pages load.
#[derive(Debug, Clone)]
pub(super) struct Site {
    site: Url,
    /// The relay of a website on this machine, which its page is told in the address. Only
    /// development builds name such a site (`crate::remote::origins`).
    relay: Option<String>,
}

impl Site {
    pub(super) fn new(relay: &str, site: &str) -> Option<Site> {
        let site = Url::parse(site).ok()?;
        let here = site.scheme() == "http" && site.host_str() == Some("localhost");
        if !here && site.scheme() != "https" {
            return None;
        }
        Some(Site {
            relay: here.then(|| relay.to_owned()),
            site,
        })
    }

    /// The website's origin, as a page's own `location.origin` says it.
    pub(super) fn origin(&self) -> String {
        self.site.origin().ascii_serialization()
    }

    /// The page's address. With a link, for a page from before it could be told one: it takes the
    /// link from its own address, as a browser's would, and asks the person first.
    pub(super) fn page(&self, link: Option<&Pairing>) -> String {
        let mut page = self.site.clone();
        page.set_path(PATH);
        page.set_query(None);
        page.query_pairs_mut().append_pair(MARK.0, MARK.1);
        if let Some(relay) = &self.relay {
            page.query_pairs_mut().append_pair("relay", relay);
        }
        page.set_fragment(link.map(|link| link.0.as_str()));
        page.into()
    }

    /// Whether `address` is the remote page: its origin and its path, and nobody's name in front.
    /// Nothing else loads in these pages, and nobody else is heard.
    pub(super) fn is_page(&self, address: &str) -> bool {
        Url::parse(address).is_ok_and(|url| {
            url.origin() == self.site.origin()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path().strip_suffix('/').unwrap_or(url.path()) == PATH
        })
    }
}

/// Where a link that leaves the page may go: a page or a mail address, in the person's own browser
/// or mail program. Nothing else opens.
pub(super) fn outside(address: &str) -> Option<String> {
    if address.len() > OUTSIDE_LIMIT {
        return None;
    }
    let url = Url::parse(address).ok()?;
    let page = matches!(url.scheme(), "https" | "http")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none();
    (page || url.scheme() == "mailto").then(|| url.into())
}

/// A pairing link's secret part: the other computer's id, the link's id and its key. It is given to
/// that computer's page once and kept nowhere: not in the log, a file, the database or an event.
#[derive(Clone)]
pub(super) struct Pairing(String);

impl Pairing {
    /// Finds the link in what was pasted: a whole one, its code alone, or either in the middle of
    /// a sentence or broken over lines. Whose website it names does not matter: only the code is
    /// taken from it, and Ghost's own page is the only one that gets it.
    pub(super) fn find(text: &str) -> Option<Pairing> {
        if text.len() > PASTED_LIMIT {
            return None;
        }
        let whole: String = text.split_whitespace().collect();
        text.split_whitespace()
            .chain([whole.as_str()])
            .find_map(Pairing::code)
    }

    fn code(text: &str) -> Option<Pairing> {
        let code = text
            .rsplit_once('#')
            .map_or(text, |(_, code)| code)
            .trim_matches(|ch: char| !ch.is_ascii_alphanumeric() && !matches!(ch, '-' | '_'));
        let mut parts = code.split('.');
        let (computer, link, key) = (parts.next()?, parts.next()?, parts.next()?);
        if parts.next().is_some() {
            return None;
        }
        decode::<16>(computer)?;
        decode::<8>(link)?;
        decode::<32>(key)?;
        Some(Pairing(code.to_owned()))
    }

    /// The part the page takes, for the one message that gives it.
    pub(super) fn secret(&self) -> &str {
        &self.0
    }

    /// The name of the computer the link is of ([`room_tag`]).
    pub(super) fn tag(&self) -> String {
        room_tag(self.0.split('.').next().unwrap_or_default())
    }
}

/// Never the code: a link that is printed is a link that is lost.
impl std::fmt::Debug for Pairing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Pairing")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_remote::crypto::encode;

    fn site() -> Site {
        Site::new("wss://onghost.dev", "https://onghost.dev").expect("the website")
    }

    /// A code made here, so nothing in this file looks like somebody's real one.
    fn code() -> String {
        format!(
            "{}.{}.{}",
            encode(&[7; 16]),
            encode(&[8; 8]),
            encode(&[9; 32])
        )
    }

    #[test]
    fn only_the_remote_page_loads() {
        let site = site();
        for own in [
            "https://onghost.dev/remote",
            "https://onghost.dev/remote/",
            "https://onghost.dev/remote?in=ghost",
            "https://onghost.dev/remote?in=ghost#a.b.c",
            "https://onghost.dev:443/remote",
        ] {
            assert!(site.is_page(own), "{own}");
        }
        for other in [
            // The same website's other pages: the person's own browser has them.
            "https://onghost.dev/",
            "https://onghost.dev/download",
            "https://onghost.dev/remote/api",
            "https://onghost.dev/remote//",
            "https://onghost.dev/remotely",
            // Another origin, however much it looks like ours.
            "http://onghost.dev/remote",
            "https://onghost.dev:8443/remote",
            "https://www.onghost.dev/remote",
            "https://onghost.dev.example/remote",
            "https://example.com/remote",
            "https://onghost.dev@example.com/remote",
            "https://somebody@onghost.dev/remote",
            "https://a:b@onghost.dev/remote",
            // What is no page at all.
            "about:blank",
            "about:srcdoc",
            "data:text/html,<p>",
            "blob:https://onghost.dev/remote",
            "javascript:alert(1)",
            "file:///C:/remote",
            "tauri://localhost/remote",
            "http://ipc.localhost/remote",
            "",
            "remote",
        ] {
            assert!(!site.is_page(other), "{other}");
        }
    }

    #[test]
    fn a_site_on_this_machine_tells_its_page_its_relay_and_ghosts_own_never_does() {
        assert_eq!(site().page(None), "https://onghost.dev/remote?in=ghost");
        let here = Site::new("ws://localhost:8799", "http://localhost:1437").expect("a local site");
        assert_eq!(
            here.page(None),
            "http://localhost:1437/remote?in=ghost&relay=ws%3A%2F%2Flocalhost%3A8799"
        );
        assert!(here.is_page(&here.page(None)));
        assert!(!here.is_page("http://localhost:1438/remote"));
        for no in ["http://onghost.dev", "file:///site", "ghost", ""] {
            assert!(Site::new("wss://onghost.dev", no).is_none(), "{no}");
        }
    }

    #[test]
    fn what_leaves_the_page_is_a_web_page_or_a_mail_address() {
        assert_eq!(
            outside("https://github.com/a/b?c=d#e").as_deref(),
            Some("https://github.com/a/b?c=d#e")
        );
        assert_eq!(
            outside("http://localhost:3000/").as_deref(),
            Some("http://localhost:3000/")
        );
        assert_eq!(
            outside("mailto:a@b.example").as_deref(),
            Some("mailto:a@b.example")
        );
        for no in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:blank",
            "ms-settings:privacy",
            "vscode://file/c:/x",
            "ghost://open",
            "https://bank.example@example.com/",
            "https://a:b@example.com/",
            "//example.com",
            "",
        ] {
            assert_eq!(outside(no), None, "{no}");
        }
        let long = format!("https://example.com/{}", "a".repeat(OUTSIDE_LIMIT));
        assert_eq!(outside(&long), None);
    }

    #[test]
    fn a_link_is_found_whole_alone_in_a_sentence_and_broken_over_lines() {
        let code = code();
        let (first, last) = code.split_at(40);
        for text in [
            format!("https://onghost.dev/remote#{code}"),
            format!("  https://onghost.dev/remote?x=1#{code}\n"),
            code.clone(),
            format!("#{code}"),
            format!("Open <https://onghost.dev/remote#{code}>, please."),
            format!("\"https://onghost.dev/remote#{code}\""),
            format!("https://onghost.dev/remote#{first}\r\n   {last}"),
        ] {
            let found = Pairing::find(&text).unwrap_or_else(|| panic!("{text}"));
            assert_eq!(found.secret(), code, "{text}");
            assert_eq!(found.tag(), room_tag(&encode(&[7; 16])));
            assert!(!format!("{found:?}").contains(&code[..10]));
        }
    }

    #[test]
    fn anything_that_is_no_link_is_refused() {
        let code = code();
        let (computer, rest) = code.split_once('.').expect("three parts");
        for text in [
            String::new(),
            "studio".into(),
            "https://onghost.dev/remote".into(),
            "https://onghost.dev/remote#".into(),
            format!("https://onghost.dev/remote#{rest}"),
            format!("https://onghost.dev/remote#{code}.more"),
            format!("https://onghost.dev/remote#{}", &code[..code.len() - 1]),
            format!("https://onghost.dev/remote#{computer}A.{rest}"),
            code.replace('.', ","),
            format!("{}{code}", " ".repeat(PASTED_LIMIT)),
        ] {
            assert!(Pairing::find(&text).is_none(), "{text}");
        }
    }

    #[test]
    fn a_link_goes_into_the_address_only_for_a_page_that_cannot_be_told() {
        let site = site();
        let link = Pairing::find(&code()).expect("a link");
        let page = site.page(Some(&link));
        assert_eq!(
            page,
            format!("https://onghost.dev/remote?in=ghost#{}", code())
        );
        assert!(site.is_page(&page));
    }
}
