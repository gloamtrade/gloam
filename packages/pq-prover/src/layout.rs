//! Row and column layout of the Spartan instance.
//!
//! Circom circuits repeat the same component many times (20 Poseidon hashers on a Merkle path).
//! Their constraint blocks are identical up to a shift of rows and wires. The layout places each
//! repeated block (a template instance) in an aligned slot: rows and W columns
//! [s 2^l, s 2^l + size). Then for every term of the block
//!   eq(rx, row) eq(ry, col) = eq(rx_lo, local row) eq(ry_lo, local col) eq(rx_hi, s) eq(ry_hi, s)
//! and the verifier evaluates the block once and scales it by sum_s eq(rx_hi, s) eq(ry_hi, s).
//! Everything else (glue constraints, single components, terms that reach outside a block) is
//! listed explicitly as residual rows.
//!
//! The layout is only a permutation of rows and witness entries: the constraint system is the
//! Circom one. Grouping hints come from the Circom .sym file; without it nothing is templated.

use crate::field::{to_word, Word, F};
use crate::Error;
use std::collections::HashMap;

/// Compact column flag for public wires (`PUB | w`, w = 0 is the constant 1).
pub const PUB: u32 = 0x8000_0000;
const NONE: u32 = u32::MAX;

pub struct Template {
    /// local rows: [A, B, C] lists of (local column, or `1 << l` for the constant wire, value)
    pub rows: Vec<[Vec<(u32, F)>; 3]>,
    /// slot of each instance
    pub slots: Vec<u32>,
}

pub struct Layout {
    /// slot size and the lo/hi split of row and column indices
    pub l: usize,
    /// compact private column (Circom private wires, then the padding entries) -> W position
    pub colmap: Vec<u32>,
    /// constraint row -> row position
    pub rowmap: Vec<u32>,
    pub templates: Vec<Template>,
    /// per constraint row: the group whose internal and constant terms the template covers
    pub covered: Vec<u32>,
    /// per compact private column: its group
    pub group_of: Vec<u32>,
}

/// Group key from a Circom signal name: the path up to the first array index
/// (`main.tree.hashers[3]`), else the first two components (`main.commitH`).
fn group_key(name: &str) -> &str {
    if let Some(i) = name.find(']') {
        return &name[..=i];
    }
    let mut dots = name.match_indices('.');
    match (dots.next(), dots.next()) {
        (Some(_), Some((j, _))) => &name[..j],
        _ => name,
    }
}

/// Group of each compact private column from a Circom .sym file (`label,wire,component,name`).
pub fn groups_from_sym(sym: &str, n_pub: usize, n_comp: usize) -> Result<Vec<u32>, Error> {
    let mut ids: HashMap<String, u32> = HashMap::new();
    let mut out = vec![NONE; n_comp];
    for line in sym.lines() {
        let mut it = line.splitn(4, ',');
        let (_, wire, _, name) = (it.next(), it.next(), it.next(), it.next());
        let wire: i64 = wire.and_then(|w| w.trim().parse().ok()).ok_or(Error::Format("bad sym line"))?;
        let name = name.ok_or(Error::Format("bad sym line"))?.trim();
        if wire <= n_pub as i64 {
            continue;
        }
        let i = wire as usize - 1 - n_pub;
        if i >= n_comp {
            return Err(Error::Format("sym wire out of range"));
        }
        if out[i] != NONE {
            continue;
        }
        let key = group_key(name).to_string();
        let next = ids.len() as u32;
        out[i] = *ids.entry(key).or_insert(next);
    }
    Ok(out)
}

/// Plan the layout. `rows` use compact columns (private `i < n_comp`, public `PUB | w`); the
/// first `n_circom` rows may be templated, the rest (ZK padding rows) are residual.
pub fn plan(
    rows: &[[Vec<(u32, F)>; 3]],
    n_circom: usize,
    n_comp: usize,
    groups: Option<&[u32]>,
    mu: usize,
    nu: usize,
) -> Result<Layout, Error> {
    let l = 8.min(mu).min(nu);
    let slot = 1usize << l;
    let none = vec![NONE; n_comp];
    let group_of: Vec<u32> = groups.map(|g| g.to_vec()).unwrap_or(none);
    let n_groups = group_of.iter().filter(|g| **g != NONE).map(|g| *g as usize + 1).max().unwrap_or(0);

    // wires of each group, ascending; local index = rank
    let mut wires: Vec<Vec<u32>> = vec![Vec::new(); n_groups];
    for (i, g) in group_of.iter().enumerate() {
        if *g != NONE {
            wires[*g as usize].push(i as u32);
        }
    }
    let mut local = vec![0u32; n_comp];
    for ws in &wires {
        for (j, w) in ws.iter().enumerate() {
            local[*w as usize] = j as u32;
        }
    }
    // each Circom row belongs to the group holding most of its private wires
    let mut row_group = vec![NONE; rows.len()];
    let mut group_rows: Vec<Vec<usize>> = vec![Vec::new(); n_groups];
    for (r, row) in rows.iter().enumerate().take(n_circom) {
        let mut count: HashMap<u32, usize> = HashMap::new();
        for lc in row {
            for (c, _) in lc {
                if c & PUB == 0 && group_of[*c as usize] != NONE {
                    *count.entry(group_of[*c as usize]).or_default() += 1;
                }
            }
        }
        if let Some((g, _)) = count.iter().max_by(|a, b| a.1.cmp(b.1).then(b.0.cmp(a.0))) {
            row_group[r] = *g;
            group_rows[*g as usize].push(r);
        }
    }
    // canonical internal form of each group: local column (or the constant), matrix, value
    let internal = |r: usize, c: u32| -> Option<u32> {
        if c == PUB {
            Some(slot as u32)
        } else if c & PUB == 0 && group_of[c as usize] == row_group[r] {
            Some(local[c as usize])
        } else {
            None
        }
    };
    type Form = Vec<Vec<(u8, u32, Word)>>;
    let mut buckets: HashMap<Form, Vec<u32>> = HashMap::new();
    for g in 0..n_groups {
        let rs = &group_rows[g];
        if rs.len() * 4 < slot || rs.len() > slot || wires[g].len() > slot {
            continue;
        }
        let mut form: Form = Vec::with_capacity(rs.len());
        for &r in rs {
            let mut f: Vec<(u8, u32, Word)> = Vec::new();
            for (m, lc) in rows[r].iter().enumerate() {
                for (c, v) in lc {
                    if let Some(lcol) = internal(r, *c) {
                        f.push((m as u8, lcol, to_word(v)));
                    }
                }
            }
            f.sort();
            form.push(f);
        }
        buckets.entry(form).or_default().push(g as u32);
    }
    // templates: forms with two or more instances, ordered by their first row
    let mut tmpl_groups: Vec<Vec<u32>> = buckets.into_values().filter(|gs| gs.len() >= 2).collect();
    for gs in tmpl_groups.iter_mut() {
        gs.sort_by_key(|g| group_rows[*g as usize][0]);
    }
    tmpl_groups.sort_by_key(|gs| group_rows[gs[0] as usize][0]);
    let max_slots = 1usize << (mu.min(nu) - l);
    let mut total = 0;
    tmpl_groups.retain(|gs| {
        if total + gs.len() <= max_slots {
            total += gs.len();
            true
        } else {
            false
        }
    });

    let mut rowmap = vec![NONE; rows.len()];
    let mut colmap = vec![NONE; n_comp];
    let mut row_used = vec![false; 1 << mu];
    let mut col_used = vec![false; 1 << nu];
    let mut covered = vec![NONE; rows.len()];
    let mut templates = Vec::new();
    let mut s = 0u32;
    for gs in &tmpl_groups {
        let first = gs[0] as usize;
        let mut trows = Vec::with_capacity(group_rows[first].len());
        for &r in &group_rows[first] {
            let mut tr: [Vec<(u32, F)>; 3] = Default::default();
            for (m, lc) in rows[r].iter().enumerate() {
                for (c, v) in lc {
                    if let Some(lcol) = internal(r, *c) {
                        tr[m].push((lcol, *v));
                    }
                }
            }
            trows.push(tr);
        }
        let mut slots = Vec::with_capacity(gs.len());
        for &g in gs {
            let base = s as usize * slot;
            for (j, &r) in group_rows[g as usize].iter().enumerate() {
                rowmap[r] = (base + j) as u32;
                row_used[base + j] = true;
                covered[r] = g;
            }
            for (j, &w) in wires[g as usize].iter().enumerate() {
                colmap[w as usize] = (base + j) as u32;
                col_used[base + j] = true;
            }
            slots.push(s);
            s += 1;
        }
        templates.push(Template { rows: trows, slots });
    }
    // everything else fills the free positions in order
    let mut next = 0usize;
    for rm in rowmap.iter_mut() {
        if *rm == NONE {
            while next < row_used.len() && row_used[next] {
                next += 1;
            }
            if next >= row_used.len() {
                return Err(Error::Format("too many constraints for mu"));
            }
            *rm = next as u32;
            row_used[next] = true;
        }
    }
    let mut next = 0usize;
    for cm in colmap.iter_mut() {
        if *cm == NONE {
            while next < col_used.len() && col_used[next] {
                next += 1;
            }
            if next >= col_used.len() {
                return Err(Error::Format("witness does not fit the W block"));
            }
            *cm = next as u32;
            col_used[next] = true;
        }
    }
    Ok(Layout { l, colmap, rowmap, templates, covered, group_of })
}

impl Layout {
    /// Is term column `c` of row `r` covered by the row's template?
    pub fn is_covered(&self, r: usize, c: u32) -> bool {
        let g = self.covered[r];
        g != NONE && (c == PUB || (c & PUB == 0 && self.group_of[c as usize] == g))
    }
}
