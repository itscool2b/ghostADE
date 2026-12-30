//! Capture a single monitor on an explicit press. Nothing goes to disk on Windows or X11.
use crate::error::AppError;

#[cfg(windows)]
#[allow(unsafe_code)]
pub(super) fn exclusive() -> bool {
    use windows_sys::Win32::UI::Shell::{
        QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState,
    };
    let mut state = 0;
    // SAFETY: the shell fills exactly one state at the provided address.
    unsafe {
        SHQueryUserNotificationState(&mut state) >= 0 && state == QUNS_RUNNING_D3D_FULL_SCREEN
    }
}
#[cfg(not(windows))]
pub(super) fn exclusive() -> bool {
    false
}

fn failed() -> AppError {
    AppError::invalid_argument(
        "Ghost could not take this screen. Check screen recording permission or paste a picture instead.",
    )
}

pub(super) fn screen(monitor: tauri::Monitor) -> Result<Vec<u8>, AppError> {
    let size = monitor.size();
    if size.width == 0
        || size.height == 0
        || u64::from(size.width) * u64::from(size.height) > 32_000_000
    {
        return Err(failed());
    }
    let pos = monitor.position();
    #[cfg(target_os = "macos")]
    {
        let ratio = monitor.scale_factor();
        let logical = |n: f64| (n / ratio).round() as i32;
        let area = format!(
            "-R{},{},{},{}",
            logical(pos.x.into()),
            logical(pos.y.into()),
            logical(size.width.into()),
            logical(size.height.into())
        );
        let temp = tempfile::tempdir().map_err(|_| failed())?;
        let target = temp.path().join("Screen.png");
        let result = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-x", "-t", "png", &area])
            .arg(&target)
            .output()
            .map_err(|_| failed())?;
        if !result.status.success() {
            return Err(failed());
        }
        std::fs::read(target).map_err(|_| failed())
    }
    #[cfg(any(windows, target_os = "linux"))]
    {
        use image::ImageEncoder as _;
        let mut rgba = read(pos.x, pos.y, size.width as i32, size.height as i32)?;
        for pixel in rgba.as_chunks_mut::<4>().0 {
            pixel.swap(0, 2);
            pixel[3] = 255;
        }
        let mut data = Vec::new();
        image::codecs::png::PngEncoder::new_with_quality(
            &mut data,
            image::codecs::png::CompressionType::Fast,
            image::codecs::png::FilterType::Adaptive,
        )
        .write_image(
            &rgba,
            size.width,
            size.height,
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|_| failed())?;
        Ok(data)
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = pos;
        Err(failed())
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn read(x: i32, y: i32, width: i32, height: i32) -> Result<Vec<u8>, AppError> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap,
        CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC,
        SRCCOPY, SelectObject,
    };

    let mut bytes = vec![0u8; width as usize * height as usize * 4];
    // SAFETY: dimensions are bounded above. Copy into a compatible bitmap, detach it before
    // GetDIBits, and always free the three GDI resources here on the calling thread. A top-down
    // 32-bit DIB takes exactly four bytes per pixel with no row padding.
    unsafe {
        let display = GetDC(null_mut());
        if display.is_null() {
            return Err(failed());
        }
        let dest = CreateCompatibleDC(display);
        let bitmap = CreateCompatibleBitmap(display, width, height);
        let mut ok = false;
        if !bitmap.is_null() && !dest.is_null() {
            let previous = SelectObject(dest, bitmap);
            if !previous.is_null() {
                let copied = BitBlt(
                    dest,
                    0,
                    0,
                    width,
                    height,
                    display,
                    x,
                    y,
                    SRCCOPY | CAPTUREBLT,
                );
                SelectObject(dest, previous);
                if copied != 0 {
                    let mut info = BITMAPINFO {
                        bmiHeader: BITMAPINFOHEADER {
                            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                            biWidth: width,
                            biHeight: -height,
                            biPlanes: 1,
                            biBitCount: 32,
                            biCompression: BI_RGB,
                            ..Default::default()
                        },
                        ..Default::default()
                    };
                    ok = GetDIBits(
                        dest,
                        bitmap,
                        0,
                        height as u32,
                        bytes.as_mut_ptr().cast(),
                        &mut info,
                        DIB_RGB_COLORS,
                    ) == height;
                }
            }
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        if !dest.is_null() {
            DeleteDC(dest);
        }
        ReleaseDC(null_mut(), display);
        if ok { Ok(bytes) } else { Err(failed()) }
    }
}

#[cfg(target_os = "linux")]
fn read(x: i32, y: i32, width: i32, height: i32) -> Result<Vec<u8>, AppError> {
    use x11rb::{
        connection::Connection,
        protocol::xproto::{ConnectionExt, ImageFormat, ImageOrder},
    };
    if super::wayland() {
        return Err(failed());
    }
    let (display, n) = x11rb::connect(None).map_err(|_| failed())?;
    let setup = display.setup();
    let screen = setup.roots.get(n).ok_or_else(failed)?;
    if !matches!(screen.root_depth, 24 | 32) || setup.image_byte_order != ImageOrder::LSB_FIRST {
        return Err(failed());
    }
    let shot = display
        .get_image(
            ImageFormat::Z_PIXMAP,
            screen.root,
            x.try_into().map_err(|_| failed())?,
            y.try_into().map_err(|_| failed())?,
            width.try_into().map_err(|_| failed())?,
            height.try_into().map_err(|_| failed())?,
            u32::MAX,
        )
        .map_err(|_| failed())?
        .reply()
        .map_err(|_| failed())?;
    if shot.data.len() != width as usize * height as usize * 4 {
        return Err(failed());
    }
    Ok(shot.data)
}
