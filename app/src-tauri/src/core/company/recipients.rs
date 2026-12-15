//! Project groups are routed only by work::intake. Never fall back to the first
//! member of an unbound group, even when an older client supplies a reply mode.
use super::types::{Room, RoomKind, TurnReason, HR_EMPLOYEE_ID};

#[derive(Debug, Clone, PartialEq)]
pub struct Recipient {
    pub employee_id: String,
    pub reason: TurnReason,
}

pub fn private_recipient(room: &Room) -> Result<Vec<Recipient>, String> {
    let [id] = room.employee_ids.as_slice() else {
        return Err("请先核对群聊负责人".into());
    };
    if room.kind != RoomKind::Dm && id != HR_EMPLOYEE_ID {
        return Err("请先核对群聊负责人".into());
    }
    Ok(vec![Recipient {
        employee_id: id.clone(),
        reason: TurnReason::OwnerDm,
    }])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_group_fallback_and_private_conversations_stay_private() {
        let mut r = crate::core::company::work_tests::fixture()
            .get_room("r")
            .unwrap()
            .unwrap();
        assert!(private_recipient(&r).is_err());
        r.employee_ids.truncate(1);
        assert!(private_recipient(&r).is_err());
        r.kind = RoomKind::Dm;
        assert_eq!(private_recipient(&r).unwrap()[0].employee_id, "chen");
        r.kind = RoomKind::Group;
        r.employee_ids = vec![HR_EMPLOYEE_ID.into()];
        assert_eq!(
            private_recipient(&r).unwrap()[0].employee_id,
            HR_EMPLOYEE_ID
        );
    }
}
