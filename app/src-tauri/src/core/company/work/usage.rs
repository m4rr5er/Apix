//! Native scopes bind metering to the original call, not the current occupant
//! of a reusable session. Receipts never authorize work or settle a turn.
use super::*;
use crate::core::pihost::PiHostManager;
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    scope: String,
    seq: u32,
    kind: String,
    failed: bool,
    tokens: Option<[u32; 4]>,
    usd: Option<f64>,
    miss: u32,
    gap: u64,
    changed: bool,
}

impl CompanyStore {
    pub(super) fn usage_scope(
        &self,
        room: &str,
        turn: Option<&Turn>,
        employee: &str,
        category: &str,
    ) -> Result<String, String> {
        let id = Uuid::new_v4().to_string();
        let attempt = turn.map(|t| &t.id);
        let chain = turn.map(|t| &t.chain_id);
        let changed = self.conn.execute(
            "INSERT INTO usage_scopes(id,room,plan,rev,node,turn_id,employee,category,started)
             SELECT ?1,r.id,p.id,p.rev,n.ordinal,?3,?5,?6,?7 FROM rooms r
             LEFT JOIN work_nodes n ON n.turn_id=?3 AND n.plan_id=?4
             LEFT JOIN work_plans p ON p.id=n.plan_id AND p.room_id=r.id
             WHERE r.id=?2 AND (?3 IS NULL OR EXISTS(SELECT 1 FROM turns t WHERE t.id=?3 AND t.room_id=r.id AND t.chain_id=?4))",
            params![id, room, attempt, chain, employee, category, now_ms()],
        ).map_err(db)?;
        if changed != 1 {
            return Err("Missing usage scope".into());
        }
        Ok(id)
    }

    fn record_usage(&self, value: Value) -> Result<bool, String> {
        let r: Receipt = serde_json::from_value(value).map_err(|_| "Invalid usage receipt")?;
        if r.seq == 0
            || r.scope.len() != 36
            || !matches!(r.kind.as_str(), "model" | "retry" | "compact" | "warm")
            || r.gap > 9_007_199_254_740_991
            || r.usd
                .is_some_and(|x| !x.is_finite() || x <= 0. || x > 1e6 || r.tokens.is_none())
        {
            return Err("Invalid usage receipt".into());
        }
        let [input, read, write, output] = match r.tokens {
            Some(t) if t.iter().all(|n| *n <= 1_000_000_000) && t != [0; 4] => t.map(Some),
            None => [None; 4],
            _ => return Err("Invalid counters".into()),
        };
        if r.miss > 0
            && (r.miss <= 1024
                || r.miss > input.unwrap_or(0) + write.unwrap_or(0)
                || !matches!(r.kind.as_str(), "model" | "retry"))
        {
            return Err("Invalid cache estimate".into());
        }
        // A repeated frame has the same native scope + per-runtime sequence.
        // Two paid calls with identical usage must not collapse into one.
        self.conn.execute(
            "INSERT INTO usage_receipts(scope,seq,kind,failed,input,reads,writes,output,usd,miss,gap,changed,recorded)
             SELECT id,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13 FROM usage_scopes
             WHERE id=?1 AND (category IN ('work','resume','image','chat') OR (?3='model' AND ?2=1))
             ON CONFLICT(scope,seq) DO NOTHING",
            params![r.scope,r.seq,r.kind,r.failed,input,read,write,output,r.usd,r.miss,r.gap,r.changed,now_ms()],
        ).map(|n| n==1).map_err(db)
    }

    fn alert_limit(&self, room: &str) -> Result<u64, String> {
        self.conn
            .query_row(
                "SELECT tokens FROM usage_alert_limits WHERE room=?1",
                [room],
                |r| r.get(0),
            )
            .optional()
            .map(|v| v.unwrap_or(0))
            .map_err(db)
    }

    fn usage_report(&self, room: &str, plan: Option<&str>) -> Result<Value, String> {
        if self.get_room(room)?.is_none() {
            return Err("Unknown room".into());
        }
        if let Some(id) = plan {
            if !self
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND id=?2)",
                    params![room, id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(db)?
            {
                return Err("Unknown plan".into());
            }
        }
        // Preserve attempts with no final frame (timeout, crash, missing SDK
        // report). A warmer alone cannot satisfy an assistant request.
        let filter = " FROM usage_scopes s LEFT JOIN usage_receipts u ON s.id=u.scope WHERE s.room=?1 AND (?2 IS NULL OR s.plan=?2)";
        let sql = format!("SELECT CASE WHEN u.kind IN ('warm','retry','compact') THEN u.kind ELSE s.category END AS bucket,
           count(u.seq),count(u.input),sum(u.input),sum(u.reads),sum(u.writes),sum(u.output),sum(u.usd),count(u.usd),sum(u.failed)
           {filter} GROUP BY bucket ORDER BY bucket");
        let mut query = self.conn.prepare(&sql).map_err(db)?;
        let groups = query
            .query_map(params![room, plan], |r| {
                let count = |i: usize| r.get::<_, Option<u64>>(i).map(|v| v.unwrap_or(0));
                Ok(json!({
                    "kind":r.get::<_,String>(0)?, "reports":count(1)?, "known":count(2)?,
                    "input":count(3)?, "read":count(4)?, "write":count(5)?, "output":count(6)?,
                    "usd":r.get::<_,Option<f64>>(7)?, "priced":count(8)?, "failed":count(9)?
                }))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        let missing:u64=self.conn.query_row(
            "SELECT count(*) FROM usage_scopes s WHERE s.room=?1 AND (?2 IS NULL OR s.plan=?2)
             AND NOT EXISTS(SELECT 1 FROM usage_receipts u WHERE s.id=u.scope AND u.kind IN ('model','retry'))",
            params![room,plan],|r|r.get(0)).map_err(db)?;
        let miss=self.conn.query_row(
            &format!("SELECT u.miss,u.gap,u.changed,u.recorded {filter} AND u.miss>=20000 ORDER BY u.recorded DESC,u.rowid DESC LIMIT 1"),
            params![room,plan],|r|Ok(json!({
                "tokens":r.get::<_,u64>(0)?,"gap":r.get::<_,u64>(1)?,
                "changed":r.get::<_,bool>(2)?,"at":r.get::<_,u64>(3)?
            }))).optional().map_err(db)?;
        // Keep historical contributions in totals, but never look up an ex-member's
        // current profile. Resolve names only against this room's current roster.
        let sql=format!("SELECT s.employee,sum(u.input+u.reads+u.writes+u.output) AS tokens,sum(u.usd),count(*)-count(u.usd)
             {filter} GROUP BY s.employee ORDER BY tokens DESC,s.employee LIMIT 32");
        let mut query = self.conn.prepare(&sql).map_err(db)?;
        let people = query
            .query_map(params![room, plan], |r| {
                Ok(json!({
                    "employee":r.get::<_,String>(0)?,"tokens":r.get::<_,Option<u64>>(1)?,
                    "usd":r.get::<_,Option<f64>>(2)?,"unpriced":r.get::<_,u64>(3)?
                }))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        Ok(
            json!({"groups":groups,"missing":missing,"miss":miss,"limit":self.alert_limit(room)?,"people":people}),
        )
    }
}

impl CompanyService {
    pub(in crate::core::company) fn observe_usage(self: &Arc<Self>, host: &PiHostManager) {
        let weak = Arc::downgrade(self);
        host.on_company_usage(move |value| {
            if let Some(svc) = weak.upgrade() {
                let scope = value["scope"].as_str().unwrap_or_default().to_owned();
                let room: Result<String, _> = {
                    let store = svc.lock();
                    match store.record_usage(value) {
                        Ok(true) => store.conn.query_row(
                            "SELECT room FROM usage_scopes WHERE id=?1",
                            [scope],
                            |r| r.get(0),
                        ),
                        Ok(false) => return,
                        Err(_) => {
                            eprintln!("Company usage receipt unavailable");
                            return;
                        }
                    }
                };
                if let Ok(room) = room {
                    svc.usage_changed(&room);
                }
            }
        });
    }

    pub(in crate::core::company) async fn metered_call(
        &self,
        host: &PiHostManager,
        room: &str,
        turn: Option<&Turn>,
        employee: &str,
        category: &str,
        mut command: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        // Persist intent before I/O. Failure, cancellation and timeouts leave an
        // explicit gap; a late receipt can fill only this scope, not a new one.
        let id = self.lock().usage_scope(room, turn, employee, category)?;
        self.usage_changed(room);
        command["usageScope"] = json!(id);
        host.call_with_timeout(command, timeout).await
    }

    pub fn company_usage(&self, room: &str, plan: Option<&str>) -> Result<Value, String> {
        self.lock().usage_report(room, plan)
    }
    pub fn set_usage_limit(&self, room: &str, expected: u64, tokens: u64) -> Result<(), String> {
        let s = self.lock();
        let tx = s.conn.unchecked_transaction().map_err(db)?;
        if tokens > 1_000_000_000
            || s.get_room(room)?.is_none_or(|r| r.archived)
            || s.alert_limit(room)? != expected
        {
            return Err("Usage reminder changed or unavailable".into());
        }
        tx.execute("INSERT INTO usage_alert_limits(room,tokens) VALUES(?1,?2) ON CONFLICT(room) DO UPDATE SET tokens=excluded.tokens",params![room,tokens]).map_err(db)?;
        tx.commit().map_err(db)?;
        drop(s);
        self.usage_changed(room);
        Ok(())
    }
}

#[cfg(test)]
mod tests;
