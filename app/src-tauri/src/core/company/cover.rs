//! Group covers are local thumbnails. Only a bounded static PNG crosses IPC, never a path.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Cursor;

const PREFIX: &str = "data:image/png;base64,";
const SIDE: u32 = 256;
const LIMIT: usize = 400 * 1024;

pub fn encode(bytes: Vec<u8>) -> String {
    format!("{PREFIX}{}", STANDARD.encode(bytes))
}

/// Check dimensions before allocating the frame and reject malformed or animated images.
pub fn decode(image: &str) -> Result<Vec<u8>, String> {
    let invalid = || "invalid room cover".to_string();
    let src = image.strip_prefix(PREFIX).filter(|s| s.len() <= LIMIT).ok_or_else(invalid)?;
    let bytes = STANDARD.decode(src).map_err(|_| invalid())?;
    let mut decoder = png::Decoder::new(Cursor::new(&bytes));
    decoder.set_limits(png::Limits { bytes: 2 * 1024 * 1024 });
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    let info = reader.info();
    if info.width != SIDE || info.height != SIDE || info.animation_control.is_some() || info.bit_depth != png::BitDepth::Eight {
        return Err(invalid());
    }
    let mut frame = vec![0; reader.output_buffer_size().ok_or_else(invalid)?];
    reader.next_frame(&mut frame).map_err(|_| invalid())?;
    reader.finish().map_err(|_| invalid())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(side: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, side, side);
        encoder.set_color(png::ColorType::Rgba);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&vec![255; (side * side * 4) as usize]).unwrap();
        writer.finish().unwrap();
        bytes
    }

    #[test]
    fn only_valid_thumbnails_roundtrip() {
        let bytes = sample(SIDE);
        assert_eq!(decode(&encode(bytes.clone())).unwrap(), bytes);
        assert!(decode(&encode(bytes[..40].to_vec())).is_err());
        assert!(decode(&encode(sample(32))).is_err());
        assert!(decode(&encode(vec![0; LIMIT])).is_err());
        assert!(decode("https://example.org/image.png").is_err());
    }
}
