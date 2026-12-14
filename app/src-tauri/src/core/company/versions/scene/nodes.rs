//! Each execution uses a new checkout of the task's pinned input. Merge only
//! independent upstream changes and never deliver a mutable directory as proof.
use super::*;
use crate::core::company::work::Plan;
impl CompanyStore {
    pub(in crate::core::company) fn validate_scene(&self, r: &Room, id: &str) -> Result<(), String> {
        let base = self.tree_base(r)?;
        self.snapshot(&r.id, &base, id)?;
        if self
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM scene_operations WHERE target=?1 AND phase!='done')",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            return Err("Unpublished scene".into());
        }
        Ok(())
    }
    pub(in crate::core::company) fn scene_receipt(&self, t: &Turn) -> Result<Value, String> {
        Ok(self.conn.query_row("SELECT c.id,c.origin,c.result,v.digest FROM scene_copies c LEFT JOIN scene_versions v ON v.room=c.room AND v.id=c.result WHERE c.turn_id=?1 AND c.room=?2 AND c.phase='ready'",params![t.id,t.room_id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"origin":r.get::<_,String>(1)?,"result":r.get::<_,Option<String>>(2)?,"digest":r.get::<_,Option<String>>(3)?}))).optional().map_err(err)?.unwrap_or(Value::Null))
    }
    pub(in crate::core::company) fn node_candidate(&self, t: &Turn) -> Result<String, String> {
        let row = self.scene_receipt(t)?;
        let id = row["result"].as_str().ok_or("Missing node candidate")?;
        let room = self.get_room(&t.room_id)?.ok_or("Missing room")?;
        let snapshot = self.snapshot(&room.id, &self.tree_base(&room)?, id)?;
        if row["digest"] != snapshot.digest || row["origin"] != json!(snapshot.parent) {
            return Err("Candidate mismatch".into());
        }
        Ok(id.to_string())
    }
    /// Read only the sealed candidate, never the mutable node checkout.
    pub(in crate::core::company) fn quality_artifact(&self, t: &Turn) -> Result<(String, String, BTreeMap<String, String>), String> {
        let id = self.node_candidate(t)?;
        let room = self.get_room(&t.room_id)?.ok_or("Missing room")?;
        let snapshot = self.snapshot(&room.id, &self.tree_base(&room)?, &id)?;
        Ok((id, snapshot.digest, snapshot.files))
    }
    fn node_origin(&self, r: &Room, t: &Turn) -> Result<Option<(String, String)>, String> {
        let (raw,index):(String,usize)=self.conn.query_row("SELECT p.plan,n.ordinal FROM work_plans p JOIN work_nodes n ON p.id=n.plan_id JOIN turns t ON t.id=n.turn_id WHERE n.turn_id=?1 AND p.room_id=?2 AND p.id=?3 AND t.status='running' AND t.employee_id=?4 AND p.state='active'",params![t.id,r.id,t.chain_id,t.employee_id],|row|Ok((row.get(0)?,row.get(1)?))).map_err(err)?;
        let plan: Plan = serde_json::from_str(&raw).map_err(err)?;
        let Some(origin) = plan.workspace_version else {
            return Ok(None);
        };
        let base = self.tree_base(r)?;
        let input = self.snapshot(&r.id, &base, &origin)?.files;
        let mut files = input.clone();
        let parents = &plan.nodes.get(index).ok_or("Missing node")?.after;
        for parent in parents {
            let id: String = self
                .conn
                .query_row(
                    "SELECT turn_id FROM work_nodes WHERE plan_id=?1 AND ordinal=?2",
                    params![t.chain_id, parent],
                    |row| row.get(0),
                )
                .map_err(err)?;
            let prior = self
                .get_turn(&id)?
                .filter(|a| a.status == TurnStatus::Done && a.room_id == r.id && a.chain_id == t.chain_id)
                .ok_or("Unconfirmed parent")?;
            let candidate = self.node_candidate(&prior)?;
            let proof = self.verified_checkpoint(&prior)?.ok_or("Missing parent checkpoint")?;
            if proof["workspace"] != self.scene_receipt(&prior)? {
                return Err("Parent changed".into());
            }
            let incoming = self.snapshot(&r.id, &base, &candidate)?.files;
            let (merged, conflicts) = combine(&input, &files, &incoming, &BTreeMap::new())?;
            if !conflicts.is_empty() {
                return Err("Upstream file conflict; review candidates".into());
            }
            files = merged;
        }
        let source = if files == input {
            origin
        } else {
            let tx = self.conn.unchecked_transaction().map_err(err)?;
            let id = self.put_scene(&r.id, &base, "input", Some(&origin), &files)?;
            tx.commit().map_err(err)?;
            id
        };
        Ok(Some((base, source)))
    }
}
impl CompanyService {
    pub(in crate::core::company) async fn prepare_node_copy(&self, r: &Room, t: &Turn) -> Result<Option<String>, String> {
        let Some((base, origin)) = self.lock().node_origin(r, t)? else {
            return Ok(None);
        };
        self.check_worktree(r).await?;
        let copy = self.fork_scene(r, &base, &origin, Some(t)).await?;
        Ok(Some(copy["path"].as_str().ok_or("Missing checkout")?.to_owned()))
    }
    pub(in crate::core::company) async fn verify_node_copy(&self, r: &Room, t: &Turn, cwd: &str) -> Result<(), String> {
        let receipt = self.lock().scene_receipt(t)?;
        let base = self.lock().tree_base(r)?;
        let path = self
            .check_copy(r, &base, receipt["id"].as_str().ok_or("Missing checkout")?)
            .await?;
        if path != Path::new(cwd) {
            return Err("Checkout moved".into());
        }
        let files = inventory(&path).await?;
        if files
            != self
                .lock()
                .snapshot(&r.id, &base, receipt["origin"].as_str().ok_or("Missing origin")?)?
                .files
        {
            return Err("Node input changed".into());
        }
        Ok(())
    }
    pub(in crate::core::company) async fn seal_node_copy(&self, r: &Room, t: &Turn) -> Result<(), String> {
        let receipt = self.lock().scene_receipt(t)?;
        let base = self.lock().tree_base(r)?;
        self.check_worktree(r).await?;
        self.capture_copy(r, &base, receipt["id"].as_str().ok_or("Missing checkout")?, Some(t))
            .await?;
        Ok(())
    }
    pub(in crate::core::company) async fn node_handoff(&self, r: &Room, t: &Turn) -> Result<Option<String>, String> {
        let receipt = self.lock().scene_receipt(t)?;
        let Some(id) = receipt["id"].as_str() else { return Ok(None) };
        let base = self.lock().tree_base(r)?;
        let path = self.check_copy(r, &base, id).await?;
        let current = inventory(&path).await?;
        Ok(Some(hash(&serde_json::to_string(&current).map_err(err)?)))
    }
}
