// SPDX-License-Identifier: GPL-3.0-or-later
// Included in bsr-vivify::convert::animation by build.mjs.
fn blend_tree(builder: &mut Builder<'_>, nodes: &[Value], refs: &[Option<ObjRef>], at: usize, depth: usize) -> Option<serde_json::Value> {
    if depth > 16 { return None; }
    let node = data(nodes.get(at)?);
    let clip = node.int("m_ClipID");
    let children = node.array("m_ChildIndices");
    if children.is_empty() && (0..u32::MAX as i64).contains(&clip) {
        let clip = builder.clip(refs.get(clip as usize).copied().flatten()?)?;
        return Some(serde_json::json!({"clip": clip}));
    }
    let kind = node.int("m_BlendType");
    if !matches!(kind, 0 | 4) {
        builder.out.log.push(format!("controller blend tree: blend type {kind} is not applied"));
        return None;
    }
    let thresholds = node.get("m_1DData").map(data).map(|d| floats_of(d.get("m_ChildThresholdArray"))).unwrap_or_default();
    let direct = node.get("m_DirectBlendData").map(data);
    let parameters = direct.map_or(&[][..], |v| v.array("m_ChildBlendEventIDArray"));
    let children: Vec<_> = children.iter().enumerate().filter_map(|(i, index)| {
        let child = blend_tree(builder, nodes, refs, index.as_i64() as usize, depth + 1)?;
        Some(serde_json::json!({"threshold": thresholds.get(i).copied().unwrap_or(i as f32), "param": parameters.get(i).map_or(0, |p| p.as_i64() as u32), "node": child}))
    }).collect();
    if children.is_empty() { return None; }
    Some(serde_json::json!({"kind": kind, "param": node.int("m_BlendEventID") as u32, "children": children}))
}
