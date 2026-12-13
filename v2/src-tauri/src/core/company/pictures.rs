//! A room image is an explicit opt-in to one recipient only. Never route image bytes
//! via plain chat history, an employee mention in a reply or an unrestricted path.
use super::{
    store::CompanyStore,
    types::{Room, RoomKind},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use std::io::Cursor;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Picture {
    pub reader: String,
    pub data: String,
}

impl Picture {
    pub fn validate(&self, room: &Room) -> Result<Vec<u8>, String> {
        if room.archived
            || !room.employee_ids.contains(&self.reader)
            || (room.kind == RoomKind::Dm && (room.employee_ids.len() != 1 || room.employee_ids.first() != Some(&self.reader)))
        {
            return Err("Invalid image recipient".into());
        }
        let fail = || "Invalid or oversized image".to_string();
        if self.data.len() > 4 * 1024 * 1024 {
            return Err(fail());
        }
        let bytes = STANDARD.decode(&self.data).map_err(|_| fail())?;
        let mut decoder = png::Decoder::new(Cursor::new(&bytes));
        decoder.set_limits(png::Limits { bytes: 24 * 1024 * 1024 });
        let mut reader = decoder.read_info().map_err(|_| fail())?;
        let info = reader.info();
        if info.animation_control.is_some()
            || info.width > 2048
            || info.height > 2048
            || info.bit_depth != png::BitDepth::Eight
            || !matches!(info.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
        {
            return Err(fail());
        }
        let mut frame = vec![
            0;
            reader
                .output_buffer_size()
                .filter(|n| *n <= 16 * 1024 * 1024)
                .ok_or_else(fail)?
        ];
        reader.next_frame(&mut frame).map_err(|_| fail())?;
        reader.finish().map_err(|_| fail())?;
        drop(reader);
        Ok(bytes)
    }
}
impl CompanyStore {
    pub fn room_picture(&self, room: &str, message: &str, employee: Option<&str>) -> Result<Option<String>, String> {
        let data:Option<Vec<u8>>=self.conn.query_row("SELECT png FROM room_images WHERE room_id=?1 AND message_id=?2 AND (?3 IS NULL OR employee_id=?3) AND length(png)<=3145728",params![room,message,employee],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        Ok(data.map(|b| STANDARD.encode(b)))
    }
}
impl super::CompanyService {
    pub fn picture(&self, room: &str, message: &str) -> Result<Option<String>, String> {
        self.lock().room_picture(room, message, None)
    }
}
