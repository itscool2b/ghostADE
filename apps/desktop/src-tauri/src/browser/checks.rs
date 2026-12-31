//! A picture belongs to a check only after the person approved the open tab and
//! its loopback origin. Never load a page, follow a link or open a guest for it.

use std::future::Future;
use std::io::Cursor;
use std::pin::Pin;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use base64::{Engine, engine::general_purpose::STANDARD};
use ghost_core::session::{PageCamera, PagePicture};
use image::{ImageFormat, ImageReader, codecs::jpeg::JpegEncoder};

use super::{Browser, Inner, Profile, Shot, Tab, host};
use crate::{error::AppError, sync::lock};

const HOUR: Duration = Duration::from_secs(3600);

#[derive(serde::Serialize, specta::Type)]
pub struct CheckPage {
    tab_id: String,
    origin: String,
    on: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Approval {
    origin: String,
    until: Instant,
}

fn local(url: &str) -> Option<String> {
    let url = tauri::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str()?, "localhost" | "127.0.0.1" | "[::1]")
        || url.port()? < 1024
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

impl Tab {
    pub(super) fn forget_other_origins(&mut self, url: Option<&str>) {
        if let Some(grant) = &self.check_page
            && url.and_then(local).as_ref() != Some(&grant.origin)
        {
            self.check_page = None;
        }
    }

    pub(super) fn ready_url(&self) -> Option<&str> {
        if !self.live
            || self.loading
            || !self.landed
            || self.crashed
            || self.error.is_some()
            || self.download_only
            || self.annotating
        {
            return None;
        }
        self.url.as_deref()
    }
}

fn active<'a>(inner: &'a Inner, chat: &str) -> Option<&'a Tab> {
    let id = inner.chats.get(chat)?.active.as_ref()?;
    inner.tabs.get(id).filter(|tab| tab.chat_id == chat)
}

fn current(inner: &Inner, chat: &str) -> Option<CheckPage> {
    let tab = active(inner, chat)?;
    let origin = local(tab.ready_url()?)?;
    let on = tab
        .check_page
        .as_ref()
        .is_some_and(|a| a.origin == origin && a.until > Instant::now());
    Some(CheckPage {
        tab_id: tab.id.clone(),
        origin,
        on,
    })
}

/// Reading a candidate exposes only the origin. Turning it on compares the tab and
/// origin the window actually offered under the same lock as the change.
pub(super) fn choose(
    browser: &Browser,
    chat: &str,
    on: Option<bool>,
    tab_id: Option<&str>,
    origin: Option<&str>,
) -> Result<Option<CheckPage>, AppError> {
    let available = cfg!(any(windows, target_os = "linux")) && browser.check().is_ok();
    let mut inner = lock(&browser.inner);
    if on == Some(false) {
        for tab in inner.tabs.values_mut().filter(|tab| tab.chat_id == chat) {
            tab.check_page = None;
        }
    }
    if on == Some(true) {
        let changed = || AppError::invalid_argument("The browser page changed. Review it again.");
        let page = current(&inner, chat).ok_or_else(changed)?;
        if !available
            || tab_id != Some(page.tab_id.as_str())
            || origin != Some(page.origin.as_str())
        {
            return Err(changed());
        }
        for tab in inner.tabs.values_mut().filter(|tab| tab.chat_id == chat) {
            tab.check_page = (tab.id == page.tab_id).then(|| Approval {
                origin: page.origin.clone(),
                until: Instant::now() + HOUR,
            });
        }
    }
    Ok(if available {
        current(&inner, chat)
    } else {
        None
    })
}

#[derive(PartialEq)]
struct Frame {
    tab: String,
    url: String,
    loads: u64,
    grant: Approval,
}

fn approved(inner: &Inner, chat: &str, profile: &Profile) -> Option<Frame> {
    if inner.profile.as_ref() != Some(profile) {
        return None;
    }
    let tab = active(inner, chat)?;
    let grant = tab.check_page.as_ref()?;
    let url = tab.ready_url()?;
    if grant.until <= Instant::now() || local(url)? != grant.origin {
        return None;
    }
    Some(Frame {
        tab: tab.id.clone(),
        url: url.to_owned(),
        loads: tab.loads,
        grant: grant.clone(),
    })
}

impl Frame {
    async fn still_shown(&self, browser: &Arc<Browser>) -> bool {
        let tab = self.tab.clone();
        browser
            .on_main("checks_location", move |_| host::current_url(&tab))
            .await
            .ok()
            .flatten()
            .as_ref()
            == Some(&self.url)
    }
}

pub(super) struct Camera {
    pub browser: Weak<Browser>,
    pub profile: Profile,
}

impl PageCamera for Camera {
    fn page(
        &self,
        chat_id: String,
        _address: Option<String>,
    ) -> Pin<Box<dyn Future<Output = Option<PagePicture>> + Send + 'static>> {
        let browser = self.browser.upgrade();
        let profile = self.profile.clone();
        Box::pin(async move {
            let browser = browser?;
            let frame = approved(&lock(&browser.inner), &chat_id, &profile)?;
            if !browser.enabled() || !frame.still_shown(&browser).await {
                return None;
            }
            let bytes = host::screenshot(&browser, &frame.tab, Shot::Viewport { quality: 82 })
                .await
                .ok()??;
            if !frame.still_shown(&browser).await {
                return None;
            }
            let picture = tokio::task::spawn_blocking(move || small_jpeg(&bytes))
                .await
                .ok()??;
            if !browser.enabled() || approved(&lock(&browser.inner), &chat_id, &profile)? != frame {
                return None;
            }
            Some(picture)
        })
    }
}

// Keep a bounded thumbnail. Re-encoding strips any metadata. Check dimensions
// before allocating a decoded buffer, and do this work off the window thread.
fn small_jpeg(data: &str) -> Option<PagePicture> {
    if data.len() > 24 * 1024 * 1024 {
        return None;
    }
    let bytes = STANDARD.decode(data).ok()?;
    let reader = || ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Jpeg);
    let (w, h) = reader().into_dimensions().ok()?;
    if w == 0 || h == 0 || w.checked_mul(h)? > 16_000_000 {
        return None;
    }
    let photo = reader().decode().ok()?;
    let photo = photo.thumbnail(w.min(1440), h.min(900)).to_rgb8();
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 76)
        .encode_image(&photo)
        .ok()?;
    (jpeg.len() <= 512 * 1024).then(|| PagePicture {
        jpeg,
        width: photo.width(),
        height: photo.height(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_development_origins_without_credentials() {
        assert_eq!(
            local("http://localhost:3100/a?b#c").as_deref(),
            Some("http://localhost:3100")
        );
        assert!(local("http://127.0.0.1:3000").is_some());
        assert!(local("https://[::1]:7443").is_some());
        for no in [
            "file:///tmp/local",
            "about:blank",
            "http://localhost",
            "https://localhost:443",
            "http://localhost.example.org:3000",
            "http://a@localhost:3100",
            "http://localhost@outside.test:3100",
            "http://192.168.1.1:3000",
        ] {
            assert!(local(no).is_none());
        }
    }

    #[test]
    fn approval_is_lost_on_expiry_or_navigation_and_does_not_cross_profiles() {
        let profile = Profile { dir: "one".into() };
        let mut inner = Inner {
            profile: Some(profile.clone()),
            ..Inner::default()
        };
        let mut tab = Tab::new(
            "tab".into(),
            "chat".into(),
            Some("http://localhost:3100".into()),
            String::new(),
        );
        tab.live = true;
        tab.landed = true;
        inner.chats.entry("chat".into()).or_default().active = Some("tab".into());
        inner.tabs.insert("tab".into(), tab);
        let permitted = |inner: &Inner| approved(inner, "chat", &profile).is_some();
        assert!(!permitted(&inner));
        let grant = Approval {
            origin: "http://localhost:3100".into(),
            until: Instant::now() + HOUR,
        };
        inner.tabs.get_mut("tab").unwrap().check_page = Some(grant.clone());
        assert!(permitted(&inner));
        assert!(approved(&inner, "other", &profile).is_none());
        assert!(approved(&inner, "chat", &Profile { dir: "two".into() }).is_none());
        inner.tabs.get_mut("tab").unwrap().loading = true;
        assert!(!permitted(&inner));
        inner.tabs.get_mut("tab").unwrap().loading = false;
        inner
            .tabs
            .get_mut("tab")
            .unwrap()
            .check_page
            .as_mut()
            .unwrap()
            .until = Instant::now();
        assert!(!permitted(&inner));
        inner.tabs.get_mut("tab").unwrap().check_page = Some(grant);
        inner
            .tabs
            .get_mut("tab")
            .unwrap()
            .forget_other_origins(Some("http://localhost:3200"));
        assert!(!permitted(&inner));
    }

    #[test]
    fn only_small_valid_pictures_are_kept() {
        assert!(small_jpeg("$$").is_none());
        assert!(small_jpeg(&STANDARD.encode([0, 1, 2])).is_none());
        let mut jpeg = Vec::new();
        JpegEncoder::new(&mut jpeg)
            .encode_image(&image::RgbImage::new(1500, 150))
            .unwrap();
        let kept = small_jpeg(&STANDARD.encode(jpeg)).unwrap();
        assert_eq!((kept.width, kept.height), (1440, 144));
        assert!(kept.jpeg.starts_with(&[0xff, 0xd8]));
    }
}
