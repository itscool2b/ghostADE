//! What the native window takes from Ghost Light and Ghost Dark: the opaque ground behind the page
//! and, on Windows, the title bar and its text; and the ground of a pane, behind another computer's
//! page. They are the design system's `--g-window`, `--g-fg-2` and `--g-glass-layer`, and
//! `packages/ui/src/graphite/tokens.test.ts` fails when the two differ.

/// `--g-window`, `--g-fg-2` and `--g-glass-layer` in one look, as red, green and blue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NativeColors {
    pub window: [u8; 3],
    pub text: [u8; 3],
    pub pane: [u8; 3],
}

pub const LIGHT: NativeColors = NativeColors {
    window: [255, 255, 255],
    text: [69, 69, 69],
    pane: [255, 255, 255],
};

pub const DARK: NativeColors = NativeColors {
    window: [9, 9, 9],
    text: [176, 176, 176],
    pane: [16, 16, 16],
};

/// The colours of one of the two looks.
pub const fn native_colors(dark: bool) -> NativeColors {
    if dark { DARK } else { LIGHT }
}
