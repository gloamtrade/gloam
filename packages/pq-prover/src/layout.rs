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
    /// per constraint row and matrix: terms a template covers
    pub covered: Vec<[Vec<bool>; 3]>,
    /// template terms an instance lacks, to subtract: (row position, matrix, W position or
    /// CONST for the constant wire, negated value)
    pub cancel: Vec<(u32, u8, i64, F)>,
}

/// Marker for the constant wire in `Layout::cancel`.
pub const CONST_COL: i64 = -1;

/// Group key from a Circom signal name: the component path through the first array-indexed
/// component within two levels (`main.tree.hashers[3]`), else the top-level component
/// (`main.commitH`, `main.rcPay`). Array indexes on the signal itself do not count.
fn group_key(name: &str) -> String {
    let parts: Vec<&str> = name.split('.').collect();
    for i in 1..parts.len().min(3) {
        if i + 1 < parts.len() && parts[i].contains('[') {
            return parts[..=i].join(".");
        }
    }
    parts[..parts.len().min(2)].join(".")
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
        let next = ids.len() as u32;
        out[i] = *ids.entry(group_key(name)).or_insert(next);
    }
    Ok(out)
}

/// A group's rows in canonical form: per row, sorted (matrix, local column or CONST, value).
type Form = Vec<Vec<(u8, i64, Word)>>;
const CONST: i64 = -1;

/// Terms in the multiset difference `a - b` of two sorted rows, after shifting b's columns.
fn row_diff(a: &[(u8, i64, Word)], b: &[(u8, i64, Word)]) -> (usize, usize) {
    // returns (|a - b|, |b - a|)
    let (mut i, mut j, mut only_a, mut only_b) = (0, 0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Equal => {
                i += 1;
                j += 1;
            }
            std::cmp::Ordering::Less => {
                only_a += 1;
                i += 1;
            }
            std::cmp::Ordering::Greater => {
                only_b += 1;
                j += 1;
            }
        }
    }
    (only_a + a.len() - i, only_b + b.len() - j)
}

fn shifted(row: &[(u8, i64, Word)], dc: i64) -> Vec<(u8, i64, Word)> {
    let mut v: Vec<(u8, i64, Word)> =
        row.iter().map(|(m, c, w)| (*m, if *c == CONST { CONST } else { c + dc }, *w)).collect();
    v.sort();
    v
}

/// Template rows (inside the slot) of a reference form.
fn template_of(form: &Form, slot: i64) -> Form {
    form.iter()
        .take(slot as usize)
        .map(|r| r.iter().filter(|(_, c, _)| *c == CONST || *c < slot).cloned().collect())
        .collect()
}

/// Terms that do not cancel between a template and an instance placed with shifts (dr, dc).
fn diff_cost(tmpl: &Form, inst: &Form, dr: i64, dc: i64, slot: i64) -> usize {
    let mut cost = 0;
    let mut seen = vec![false; tmpl.len()];
    for (i, row) in inst.iter().enumerate() {
        let j = i as i64 + dr;
        if j < 0 || j >= slot {
            cost += row.len();
            continue;
        }
        let sh = shifted(row, dc);
        if (j as usize) < tmpl.len() {
            seen[j as usize] = true;
            let (a, b) = row_diff(&tmpl[j as usize], &sh);
            cost += a + b;
        } else {
            cost += sh.len();
        }
    }
    cost + tmpl.iter().zip(&seen).filter(|(_, s)| !**s).map(|(r, _)| r.len()).sum::<usize>()
}

struct Instance {
    group: usize,
    dr: i64,
    dc: i64,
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
    let group_of: Vec<u32> = groups.map(|g| g.to_vec()).unwrap_or_else(|| vec![NONE; n_comp]);
    let n_groups = group_of.iter().filter(|g| **g != NONE).map(|g| *g as usize + 1).max().unwrap_or(0);

    // wires of each group, ascending; local index = rank
    let mut wires: Vec<Vec<u32>> = vec![Vec::new(); n_groups];
    for (i, g) in group_of.iter().enumerate() {
        if *g != NONE {
            wires[*g as usize].push(i as u32);
        }
    }
    let mut local = vec![0i64; n_comp];
    for ws in &wires {
        for (j, w) in ws.iter().enumerate() {
            local[*w as usize] = j as i64;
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
    // the group-internal terms of a row: local column (or CONST), with the term's place
    let internal = |r: usize, c: u32| -> Option<i64> {
        if c == PUB {
            Some(CONST)
        } else if c & PUB == 0 && group_of[c as usize] == row_group[r] {
            Some(local[c as usize])
        } else {
            None
        }
    };
    let form_of = |g: usize| -> Form {
        group_rows[g]
            .iter()
            .map(|&r| {
                let mut f: Vec<(u8, i64, Word)> = Vec::new();
                for (m, lc) in rows[r].iter().enumerate() {
                    for (c, v) in lc {
                        if let Some(lc) = internal(r, *c) {
                            f.push((m as u8, lc, to_word(v)));
                        }
                    }
                }
                f.sort();
                f
            })
            .collect()
    };
    // candidates: blocks of 64..512 rows; each joins the first template it nearly matches
    // (shifts up to 8 rows/columns, at most 5% of the template's terms left over), else starts one
    let mut cands: Vec<usize> = (0..n_groups)
        .filter(|&g| group_rows[g].len() * 4 >= slot && group_rows[g].len() <= 2 * slot && wires[g].len() <= 2 * slot)
        .collect();
    cands.sort_by_key(|&g| group_rows[g][0]);
    let mut tmpls: Vec<(Form, Vec<Instance>)> = Vec::new();
    for &g in &cands {
        let form = form_of(g);
        let mut placed = false;
        for (tf, insts) in tmpls.iter_mut() {
            let terms: usize = tf.iter().map(|r| r.len()).sum();
            let mut best = (usize::MAX, 0, 0);
            for dr in -8i64..=8 {
                for dc in -8i64..=8 {
                    let cost = diff_cost(tf, &form, dr, dc, slot as i64);
                    if cost < best.0 {
                        best = (cost, dr, dc);
                    }
                }
            }
            if best.0 * 20 <= terms {
                insts.push(Instance { group: g, dr: best.1, dc: best.2 });
                placed = true;
                break;
            }
        }
        if !placed {
            tmpls.push((template_of(&form, slot as i64), vec![Instance { group: g, dr: 0, dc: 0 }]));
        }
    }
    tmpls.retain(|(_, insts)| insts.len() >= 2);
    let max_slots = 1usize << (mu.min(nu) - l);
    let mut total = 0;
    tmpls.retain(|(_, insts)| {
        if total + insts.len() <= max_slots {
            total += insts.len();
            true
        } else {
            false
        }
    });

    let mut rowmap = vec![NONE; rows.len()];
    let mut colmap = vec![NONE; n_comp];
    let mut row_used = vec![false; 1 << mu];
    let mut col_used = vec![false; 1 << nu];
    // per row and matrix: which terms the template covers
    let mut covered: Vec<[Vec<bool>; 3]> =
        rows.iter().map(|r| [vec![false; r[0].len()], vec![false; r[1].len()], vec![false; r[2].len()]]).collect();
    // template terms an instance lacks: (slot row, matrix, slot column or CONST, value), subtracted
    let mut cancel: Vec<(u32, u8, i64, F)> = Vec::new();
    let mut templates = Vec::new();
    let mut s = 0u32;
    for (tf, insts) in &tmpls {
        let width = tf.iter().flatten().filter(|(_, c, _)| *c != CONST).map(|(_, c, _)| *c + 1).max().unwrap_or(0);
        let mut trows: Vec<[Vec<(u32, F)>; 3]> = Vec::with_capacity(tf.len());
        for r in tf {
            let mut tr: [Vec<(u32, F)>; 3] = Default::default();
            for (m, c, w) in r {
                let col = if *c == CONST { slot as u32 } else { *c as u32 };
                tr[*m as usize].push((col, crate::field::from_word(w).unwrap()));
            }
            trows.push(tr);
        }
        let mut slots = Vec::with_capacity(insts.len());
        for inst in insts {
            let base = s as usize * slot;
            for j in 0..tf.len() {
                row_used[base + j] = true;
            }
            for c in 0..width as usize {
                col_used[base + c] = true;
            }
            let mut seen = vec![false; tf.len()];
            for (i, &r) in group_rows[inst.group].iter().enumerate() {
                let j = i as i64 + inst.dr;
                if j < 0 || j >= slot as i64 {
                    continue;
                }
                rowmap[r] = (base as i64 + j) as u32;
                row_used[(base as i64 + j) as usize] = true;
                if j as usize >= tf.len() {
                    continue;
                }
                seen[j as usize] = true;
                // match this row's internal terms against template row j (multiset)
                let mut avail: HashMap<(u8, i64, Word), usize> = HashMap::new();
                for t in &tf[j as usize] {
                    *avail.entry(t.clone()).or_default() += 1;
                }
                for (m, lc) in rows[r].iter().enumerate() {
                    for (k, (c, v)) in lc.iter().enumerate() {
                        if let Some(lcol) = internal(r, *c) {
                            let sc = if lcol == CONST { CONST } else { lcol + inst.dc };
                            if sc != CONST && (sc < 0 || sc >= slot as i64) {
                                continue;
                            }
                            let key = (m as u8, sc, to_word(v));
                            if let Some(n) = avail.get_mut(&key) {
                                if *n > 0 {
                                    *n -= 1;
                                    covered[r][m][k] = true;
                                }
                            }
                        }
                    }
                }
                // template terms this instance lacks, in template order (deterministic)
                for t in &tf[j as usize] {
                    if let Some(n) = avail.get_mut(t) {
                        if *n > 0 {
                            *n -= 1;
                            let (m, c, w) = t;
                            cancel.push(((base as i64 + j) as u32, *m, if *c == CONST { CONST } else { base as i64 + c }, -crate::field::from_word(w).unwrap()));
                        }
                    }
                }
            }
            for (j, sn) in seen.iter().enumerate() {
                if !sn {
                    for (m, c, w) in &tf[j] {
                        cancel.push(((base + j) as u32, *m, if *c == CONST { CONST } else { base as i64 + c }, -crate::field::from_word(w).unwrap()));
                    }
                }
            }
            for (i, &w) in wires[inst.group].iter().enumerate() {
                let c = i as i64 + inst.dc;
                if c >= 0 && c < slot as i64 {
                    colmap[w as usize] = (base as i64 + c) as u32;
                    col_used[(base as i64 + c) as usize] = true;
                }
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
    Ok(Layout { l, colmap, rowmap, templates, covered, cancel })
}
