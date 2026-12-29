//! What the native window takes from Ghost Light and Ghost Dark: the opaque ground behind the page
//! and, on Windows, the title bar and its text. They are the design system's `--g-window` and
//! `--g-fg-2`, and `packages/ui/src/graphite/tokens.test.ts` fails when the two differ.

/// `--g-window` and `--g-fg-2` in one look, as red, green and blue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NativeColors {
    pub window: [u8; 3],
    pub text: [u8; 3],
}

pub const LIGHT: NativeColors = NativeColors {
    window: [255, 255, 255],
    text: [69, 69, 69],
};

pub const DARK: NativeColors = NativeColors {
    window: [9, 9, 9],
    text: [176, 176, 176],
};

/// The colours of one of the two looks.
pub const fn native_colors(dark: bool) -> NativeColors {
    if dark { DARK } else { LIGHT }
}
