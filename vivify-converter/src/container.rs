// SPDX-License-Identifier: GPL-3.0-or-later
//! bsr-vivify converts a material or a texture without a prefab only by its name in the bundle's container, and most
//! have none. This gives names to more objects, in a copy of the bundle.

use bsr_vivify::unity::bundle::Bundle;
use bsr_vivify::unity::serialized::SerializedFile;
use bsr_vivify::{class, keep_serialized, AssetBundle, ObjRef};

/// Bytes of a PPtr in the preload table.
const POINTER: usize = 12;

/// The bundle without compression, with `objects` in its container.
pub fn with_names(windows: &[u8], objects: &[(String, ObjRef)]) -> Result<Vec<u8>, String> {
    let AssetBundle {
        mut bundle, files, ..
    } = AssetBundle::parse(windows).map_err(|e| e.to_string())?;
    let starts: Vec<usize> = bundle
        .nodes
        .iter()
        .filter(|node| keep_serialized(node))
        .map(|node| node.offset as usize)
        .collect();
    for (index, (_, file)) in files.iter().enumerate() {
        let own: Vec<(&str, i64)> = objects
            .iter()
            .filter(|(_, r)| r.0 == index)
            .map(|(name, r)| (name.as_str(), r.1))
            .collect();
        if !own.is_empty() {
            add_names(&mut bundle.data, starts[index], file, &own)?;
        }
    }
    drop(files);
    Ok(uncompressed(&bundle))
}

/// The entries take the place of the preload table, which the converter does not read: no object moves.
fn add_names(
    data: &mut [u8],
    start: usize,
    file: &SerializedFile,
    names: &[(&str, i64)],
) -> Result<(), String> {
    let mut objects = file.objects.iter();
    let info = objects
        .find(|o| o.class_id == class::ASSET_BUNDLE)
        .ok_or("no container")?;
    let value = file.read(info).map_err(|e| e.to_string())?;
    let mut fields = value.fields().iter().map(|(name, _)| name.as_str());
    if !["m_Name", "m_PreloadTable", "m_Container"]
        .iter()
        .all(|&name| fields.next() == Some(name))
    {
        return Err("a container of another layout".into());
    }
    let bytes = |word: u32| match file.big_endian {
        true => word.to_be_bytes(),
        false => word.to_le_bytes(),
    };
    let string = |text: &str| {
        let mut out = bytes(text.len() as u32).to_vec();
        out.extend_from_slice(text.as_bytes());
        out.resize(out.len().next_multiple_of(4), 0);
        out
    };
    let object = start + info.byte_start as usize;
    let object = data
        .get_mut(object..object + info.byte_size as usize)
        .ok_or("a truncated container")?;
    let mut out = string(value.string("m_Name"));
    let table = out.len() + 4 + value.array("m_PreloadTable").len() * POINTER;
    let Some(rest) = object.get(table..).filter(|rest| rest.len() >= 4) else {
        return Err("a truncated container".into());
    };
    let count = [rest[0], rest[1], rest[2], rest[3]];
    let count = match file.big_endian {
        true => u32::from_be_bytes(count),
        false => u32::from_le_bytes(count),
    };
    out.extend(bytes(0));
    out.extend(bytes(count + names.len() as u32));
    for (name, path_id) in names {
        out.extend(string(name));
        // the preload range and the file of the asset
        out.extend([0; 12]);
        out.extend(match file.big_endian {
            true => path_id.to_be_bytes(),
            false => path_id.to_le_bytes(),
        });
    }
    out.extend_from_slice(&rest[4..]);
    if out.len() > object.len() {
        return Err("no room for more names in the container".into());
    }
    out.resize(object.len(), 0);
    object.copy_from_slice(&out);
    Ok(())
}

fn uncompressed(bundle: &Bundle) -> Vec<u8> {
    let size = bundle.data.len() as u32;
    // the hash of the data, then one block
    let mut info = vec![0; 16];
    info.extend(1u32.to_be_bytes());
    info.extend([size.to_be_bytes(), size.to_be_bytes()].concat());
    info.extend(0u16.to_be_bytes());
    info.extend((bundle.nodes.len() as u32).to_be_bytes());
    for node in &bundle.nodes {
        info.extend(node.offset.to_be_bytes());
        info.extend(node.size.to_be_bytes());
        info.extend(node.flags.to_be_bytes());
        info.extend(node.path.as_bytes());
        info.push(0);
    }
    let mut out = b"UnityFS\0".to_vec();
    out.extend(6u32.to_be_bytes());
    for text in [&bundle.header.unity_version, &bundle.header.unity_revision] {
        out.extend(text.as_bytes());
        out.push(0);
    }
    // the size of the file, twice that of `info`, and a flag: `info` comes next
    let length = out.len() + 20 + info.len() + bundle.data.len();
    out.reserve_exact(length - out.len());
    out.extend((length as i64).to_be_bytes());
    out.extend([(info.len() as u32).to_be_bytes(); 2].concat());
    out.extend(0x40u32.to_be_bytes());
    out.extend(info);
    out.extend_from_slice(&bundle.data);
    out
}
