// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_chess.rs — Chess game engine for AI Colosseum.
//! Long-horizon strategy measuring: planning, long-context stability,
//! rule retention (complex chess rules), and strategic scoring.

use crate::score_store::try_get_score_pool;
use serde::{Deserialize, Serialize};

// ─── Color / piece constants ──────────────────────────────────────────────────

pub const WHITE: u8 = 0;
pub const BLACK: u8 = 1;
pub const KING: u8 = 0;
pub const QUEEN: u8 = 1;
pub const ROOK: u8 = 2;
pub const BISHOP: u8 = 3;
pub const KNIGHT: u8 = 4;
pub const PAWN: u8 = 5;

/// Centipawn material values (king is arbitrarily large).
const PIECE_VAL: [i32; 6] = [20_000, 900, 500, 330, 320, 100];

// ─── Board types ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Piece {
    pub c: u8, // WHITE or BLACK
    pub k: u8, // KING, QUEEN, ROOK, BISHOP, KNIGHT, or PAWN
}

/// Full chess game state — serialised to JSON in colosseum_match_states.
///
/// Board indexing: sq = file + rank × 8
///   a1 = 0  …  h1 = 7
///   a8 = 56 …  h8 = 63
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChessState {
    pub board: Vec<Option<Piece>>, // len 64
    pub to_move: u8,               // WHITE or BLACK
    pub castling: [bool; 4],       // [WK, WQ, BK, BQ]
    pub ep: Option<u8>,            // en-passant target sq, if any
    pub half: u32,                 // halfmove clock (50-move rule)
    pub full: u32,                 // fullmove number
    pub phase: String,             // "playing" | "complete"
    pub outcome: String, // "pending" | "white_wins" | "black_wins" | "draw" | "stalemate" | "aborted"
    /// "agent:{model_id}" | "human" | "cpu"
    pub white_player: String,
    pub black_player: String,
    pub move_history: Vec<String>,
    #[serde(default)]
    pub position_history: Vec<String>,
    pub turn_number: u32,
    pub event_log: Vec<String>,
}

/// Internal-only move representation.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Move {
    from: u8,
    to: u8,
    promo: u8, // 0=none, 1=Q, 2=R, 3=B, 4=N  (matches QUEEN/ROOK/BISHOP/KNIGHT constants)
}

// ─── Square helpers ───────────────────────────────────────────────────────────

#[inline]
fn file_of(sq: u8) -> i8 {
    (sq % 8) as i8
}
#[inline]
fn rank_of(sq: u8) -> i8 {
    (sq / 8) as i8
}
#[inline]
fn make_sq(f: i8, r: i8) -> u8 {
    (r * 8 + f) as u8
}
#[inline]
fn on_board(f: i8, r: i8) -> bool {
    (0..8).contains(&f) && (0..8).contains(&r)
}

fn sq_to_alg(sq: u8) -> String {
    format!("{}{}", (b'a' + sq % 8) as char, (b'1' + sq / 8) as char)
}

fn alg_to_sq(s: &str) -> Option<u8> {
    let b = s.as_bytes();
    if b.len() < 2 {
        return None;
    }
    let f = b[0] as i8 - b'a' as i8;
    let r = b[1] as i8 - b'1' as i8;
    if !on_board(f, r) {
        return None;
    }
    Some(make_sq(f, r))
}

fn move_to_uci(m: &Move) -> String {
    let mut s = format!("{}{}", sq_to_alg(m.from), sq_to_alg(m.to));
    match m.promo {
        1 => s.push('q'),
        2 => s.push('r'),
        3 => s.push('b'),
        4 => s.push('n'),
        _ => {}
    }
    s
}

fn position_piece_char(p: &Piece) -> char {
    let ch = match p.k {
        KING => 'K',
        QUEEN => 'Q',
        ROOK => 'R',
        BISHOP => 'B',
        KNIGHT => 'N',
        _ => 'P',
    };
    if p.c == WHITE {
        ch
    } else {
        ch.to_ascii_lowercase()
    }
}

fn position_key(state: &ChessState) -> String {
    let mut key = String::with_capacity(96);
    for sq in 0..64usize {
        key.push(
            state.board[sq]
                .as_ref()
                .map(position_piece_char)
                .unwrap_or('.'),
        );
    }
    key.push('|');
    key.push(if state.to_move == WHITE { 'w' } else { 'b' });
    key.push('|');
    for can_castle in state.castling {
        key.push(if can_castle { '1' } else { '0' });
    }
    key.push('|');
    if let Some(ep) = state.ep {
        key.push_str(&sq_to_alg(ep));
    } else {
        key.push('-');
    }
    key
}

fn position_repetition_count(state: &ChessState) -> usize {
    let key = position_key(state);
    state.position_history.iter().filter(|p| *p == &key).count()
}

fn parse_uci(uci: &str) -> Option<Move> {
    if uci.len() < 4 {
        return None;
    }
    let from = alg_to_sq(&uci[0..2])?;
    let to = alg_to_sq(&uci[2..4])?;
    let promo = if uci.len() >= 5 {
        match uci.chars().nth(4).unwrap_or('q') {
            'q' | 'Q' => 1,
            'r' | 'R' => 2,
            'b' | 'B' => 3,
            'n' | 'N' => 4,
            _ => 1,
        }
    } else {
        0
    };
    Some(Move { from, to, promo })
}

// ─── Move generation ──────────────────────────────────────────────────────────

const DIAG: [(i8, i8); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
const STRAIGHT: [(i8, i8); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
const ALL8: [(i8, i8); 8] = [
    (-1, -1),
    (-1, 0),
    (-1, 1),
    (0, -1),
    (0, 1),
    (1, -1),
    (1, 0),
    (1, 1),
];
const JUMPS: [(i8, i8); 8] = [
    (-2, -1),
    (-2, 1),
    (-1, -2),
    (-1, 2),
    (1, -2),
    (1, 2),
    (2, -1),
    (2, 1),
];

fn push_or_promo(from: u8, to: u8, is_promo: bool, out: &mut Vec<Move>) {
    if is_promo {
        for p in [1u8, 2, 3, 4] {
            out.push(Move { from, to, promo: p });
        }
    } else {
        out.push(Move { from, to, promo: 0 });
    }
}

fn slide(board: &[Option<Piece>], sq: u8, df: i8, dr: i8, color: u8, out: &mut Vec<Move>) {
    let (mut f, mut r) = (file_of(sq) + df, rank_of(sq) + dr);
    while on_board(f, r) {
        let to = make_sq(f, r);
        match &board[to as usize] {
            None => out.push(Move {
                from: sq,
                to,
                promo: 0,
            }),
            Some(p) => {
                if p.c != color {
                    out.push(Move {
                        from: sq,
                        to,
                        promo: 0,
                    });
                }
                break;
            }
        }
        f += df;
        r += dr;
    }
}

fn gen_sq(
    board: &[Option<Piece>],
    sq: u8,
    ep: Option<u8>,
    castling: &[bool; 4],
    out: &mut Vec<Move>,
) {
    let piece = match &board[sq as usize] {
        Some(p) => p,
        None => return,
    };
    let (color, kind) = (piece.c, piece.k);
    let (f, r) = (file_of(sq), rank_of(sq));

    match kind {
        PAWN => {
            let dir: i8 = if color == WHITE { 1 } else { -1 };
            let start: i8 = if color == WHITE { 1 } else { 6 };
            let promo_r: i8 = if color == WHITE { 7 } else { 0 };
            let r1 = r + dir;
            if on_board(f, r1) {
                let to = make_sq(f, r1);
                if board[to as usize].is_none() {
                    push_or_promo(sq, to, r1 == promo_r, out);
                    if r == start {
                        let r2 = r + 2 * dir;
                        let to2 = make_sq(f, r2);
                        if board[to2 as usize].is_none() {
                            out.push(Move {
                                from: sq,
                                to: to2,
                                promo: 0,
                            });
                        }
                    }
                }
            }
            for df in [-1i8, 1i8] {
                let f2 = f + df;
                if !on_board(f2, r1) {
                    continue;
                }
                let to = make_sq(f2, r1);
                let is_cap = board[to as usize]
                    .as_ref()
                    .map(|p| p.c != color)
                    .unwrap_or(false);
                if is_cap || ep == Some(to) {
                    push_or_promo(sq, to, r1 == promo_r, out);
                }
            }
        }
        KNIGHT => {
            for &(df, dr) in &JUMPS {
                let (f2, r2) = (f + df, r + dr);
                if !on_board(f2, r2) {
                    continue;
                }
                let to = make_sq(f2, r2);
                if board[to as usize]
                    .as_ref()
                    .map(|p| p.c == color)
                    .unwrap_or(false)
                {
                    continue;
                }
                out.push(Move {
                    from: sq,
                    to,
                    promo: 0,
                });
            }
        }
        BISHOP => {
            for &(df, dr) in &DIAG {
                slide(board, sq, df, dr, color, out);
            }
        }
        ROOK => {
            for &(df, dr) in &STRAIGHT {
                slide(board, sq, df, dr, color, out);
            }
        }
        QUEEN => {
            for &(df, dr) in &ALL8 {
                slide(board, sq, df, dr, color, out);
            }
        }
        KING => {
            for &(df, dr) in &ALL8 {
                let (f2, r2) = (f + df, r + dr);
                if !on_board(f2, r2) {
                    continue;
                }
                let to = make_sq(f2, r2);
                if board[to as usize]
                    .as_ref()
                    .map(|p| p.c == color)
                    .unwrap_or(false)
                {
                    continue;
                }
                out.push(Move {
                    from: sq,
                    to,
                    promo: 0,
                });
            }
            // Castling (pseudo-legal; legality filter rejects if king passes through check)
            if color == WHITE && sq == 4 {
                if castling[0] && board[5].is_none() && board[6].is_none() {
                    out.push(Move {
                        from: 4,
                        to: 6,
                        promo: 0,
                    });
                }
                if castling[1] && board[1].is_none() && board[2].is_none() && board[3].is_none() {
                    out.push(Move {
                        from: 4,
                        to: 2,
                        promo: 0,
                    });
                }
            } else if color == BLACK && sq == 60 {
                if castling[2] && board[61].is_none() && board[62].is_none() {
                    out.push(Move {
                        from: 60,
                        to: 62,
                        promo: 0,
                    });
                }
                if castling[3] && board[57].is_none() && board[58].is_none() && board[59].is_none()
                {
                    out.push(Move {
                        from: 60,
                        to: 58,
                        promo: 0,
                    });
                }
            }
        }
        _ => {}
    }
}

// ─── Attack detection ─────────────────────────────────────────────────────────

fn attacked(board: &[Option<Piece>], sq: u8, by: u8) -> bool {
    let (f, r) = (file_of(sq) as i8, rank_of(sq) as i8);

    for &(df, dr) in &JUMPS {
        let (f2, r2) = (f + df, r + dr);
        if on_board(f2, r2) {
            let s = make_sq(f2, r2);
            if matches!(&board[s as usize], Some(p) if p.c == by && p.k == KNIGHT) {
                return true;
            }
        }
    }
    for &(df, dr) in &DIAG {
        let (mut f2, mut r2) = (f + df, r + dr);
        while on_board(f2, r2) {
            let s = make_sq(f2, r2);
            match &board[s as usize] {
                Some(p) if p.c == by && (p.k == BISHOP || p.k == QUEEN) => return true,
                Some(_) => break,
                None => {}
            }
            f2 += df;
            r2 += dr;
        }
    }
    for &(df, dr) in &STRAIGHT {
        let (mut f2, mut r2) = (f + df, r + dr);
        while on_board(f2, r2) {
            let s = make_sq(f2, r2);
            match &board[s as usize] {
                Some(p) if p.c == by && (p.k == ROOK || p.k == QUEEN) => return true,
                Some(_) => break,
                None => {}
            }
            f2 += df;
            r2 += dr;
        }
    }
    // Pawns: a pawn of color `by` that attacks `sq` is located one rank "behind" `sq` from `by`'s perspective
    let pdir: i8 = if by == WHITE { -1 } else { 1 };
    for df in [-1i8, 1i8] {
        let (f2, r2) = (f + df, r + pdir);
        if on_board(f2, r2) {
            let s = make_sq(f2, r2);
            if matches!(&board[s as usize], Some(p) if p.c == by && p.k == PAWN) {
                return true;
            }
        }
    }
    for &(df, dr) in &ALL8 {
        let (f2, r2) = (f + df, r + dr);
        if on_board(f2, r2) {
            let s = make_sq(f2, r2);
            if matches!(&board[s as usize], Some(p) if p.c == by && p.k == KING) {
                return true;
            }
        }
    }
    false
}

fn king_sq(board: &[Option<Piece>], color: u8) -> u8 {
    board
        .iter()
        .position(|p| matches!(p, Some(x) if x.c == color && x.k == KING))
        .unwrap_or(255) as u8
}

fn in_check(board: &[Option<Piece>], color: u8) -> bool {
    let ksq = king_sq(board, color);
    ksq != 255 && attacked(board, ksq, 1 - color)
}

// ─── Apply move (board-level, no state update) ────────────────────────────────

fn do_move(
    board: &[Option<Piece>],
    castling: &[bool; 4],
    ep: Option<u8>,
    m: &Move,
) -> (Vec<Option<Piece>>, [bool; 4], Option<u8>) {
    let mut nb = board.to_vec();
    let mut nc = *castling;

    let piece = nb[m.from as usize]
        .take()
        .expect("do_move: empty from-square");

    // En-passant capture: remove the captured pawn
    if piece.k == PAWN && Some(m.to) == ep {
        let cap_rank = if piece.c == WHITE {
            rank_of(m.to) - 1
        } else {
            rank_of(m.to) + 1
        };
        nb[make_sq(file_of(m.to), cap_rank) as usize] = None;
    }

    // Castling: also move the rook
    if piece.k == KING {
        let df = file_of(m.to) - file_of(m.from);
        let rnk = rank_of(m.from);
        if df == 2 {
            nb[make_sq(5, rnk) as usize] = nb[make_sq(7, rnk) as usize].take();
        } else if df == -2 {
            nb[make_sq(3, rnk) as usize] = nb[make_sq(0, rnk) as usize].take();
        }
        if piece.c == WHITE {
            nc[0] = false;
            nc[1] = false;
        } else {
            nc[2] = false;
            nc[3] = false;
        }
    }
    if piece.k == ROOK {
        match m.from {
            0 => nc[1] = false,
            7 => nc[0] = false,
            56 => nc[3] = false,
            63 => nc[2] = false,
            _ => {}
        }
    }
    // Revoke castling if a rook is captured
    match m.to {
        0 => nc[1] = false,
        7 => nc[0] = false,
        56 => nc[3] = false,
        63 => nc[2] = false,
        _ => {}
    }

    // Promotion: promo=1→Q, 2→R, 3→B, 4→N (matches QUEEN/ROOK/BISHOP/KNIGHT constants)
    let final_piece = if m.promo != 0 {
        Piece {
            c: piece.c,
            k: m.promo,
        }
    } else {
        piece.clone()
    };
    nb[m.to as usize] = Some(final_piece);

    // En-passant target for next move
    let new_ep = if piece.k == PAWN && (rank_of(m.to) - rank_of(m.from)).unsigned_abs() == 2 {
        let ep_rank = if piece.c == WHITE {
            rank_of(m.to) - 1
        } else {
            rank_of(m.to) + 1
        };
        Some(make_sq(file_of(m.from), ep_rank))
    } else {
        None
    };

    (nb, nc, new_ep)
}

// ─── Legal move generation ────────────────────────────────────────────────────

fn legal_move_structs(state: &ChessState) -> Vec<Move> {
    let mut pseudo = Vec::with_capacity(64);
    for (i, p) in state.board.iter().enumerate() {
        if p.as_ref().map(|x| x.c == state.to_move).unwrap_or(false) {
            gen_sq(
                &state.board,
                i as u8,
                state.ep,
                &state.castling,
                &mut pseudo,
            );
        }
    }

    let color = state.to_move;
    let opp = 1 - color;
    pseudo
        .into_iter()
        .filter(|m| {
            // Castling: king must not start in check and must not pass through an attacked square
            let is_castle = state.board[m.from as usize]
                .as_ref()
                .map(|p| p.k == KING)
                .unwrap_or(false)
                && (file_of(m.to) - file_of(m.from)).unsigned_abs() == 2;
            if is_castle {
                if in_check(&state.board, color) {
                    return false;
                }
                let mid = make_sq((file_of(m.from) + file_of(m.to)) / 2, rank_of(m.from));
                if attacked(&state.board, mid, opp) {
                    return false;
                }
            }
            let (nb, _, _) = do_move(&state.board, &state.castling, state.ep, m);
            !in_check(&nb, color)
        })
        .collect()
}

pub fn legal_moves(state: &ChessState) -> Vec<String> {
    legal_move_structs(state).iter().map(move_to_uci).collect()
}

pub fn is_complete(state: &ChessState) -> bool {
    state.phase == "complete"
}

// ─── Apply action (external API) ─────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal).
/// Strategy score = 1.0 for any legal move; illegal moves do not advance state.
pub fn apply_action(state: &ChessState, uci: &str) -> (ChessState, f64, bool) {
    let legal = legal_move_structs(state);
    let cleaned = uci.trim().to_lowercase();
    let m = match legal.iter().find(|m| move_to_uci(m) == cleaned) {
        Some(m) => m.clone(),
        None => return (state.clone(), 0.0, false),
    };

    let mut position_history = state.position_history.clone();
    if position_history.is_empty() {
        position_history.push(position_key(state));
    }

    let (nb, nc, new_ep) = do_move(&state.board, &state.castling, state.ep, &m);
    let is_cap_or_pawn = state.board[m.to as usize].is_some()
        || state.board[m.from as usize]
            .as_ref()
            .map(|p| p.k == PAWN)
            .unwrap_or(false);

    let new_half = if is_cap_or_pawn { 0 } else { state.half + 1 };
    let new_full = if state.to_move == BLACK {
        state.full + 1
    } else {
        state.full
    };
    let next_color = 1 - state.to_move;

    let mut new_state = state.clone();
    new_state.board = nb;
    new_state.castling = nc;
    new_state.ep = new_ep;
    new_state.half = new_half;
    new_state.full = new_full;
    new_state.to_move = next_color;
    new_state.move_history.push(cleaned.clone());
    new_state.position_history = position_history;
    new_state.position_history.push(position_key(&new_state));
    new_state.turn_number += 1;

    // Game-end detection
    let next_legal = legal_move_structs(&new_state);
    if next_legal.is_empty() {
        new_state.phase = "complete".to_string();
        if in_check(&new_state.board, next_color) {
            new_state.outcome = if state.to_move == WHITE {
                "white_wins"
            } else {
                "black_wins"
            }
            .to_string();
            let winner = if state.to_move == WHITE {
                "White"
            } else {
                "Black"
            };
            new_state
                .event_log
                .push(format!("Checkmate — {} wins!", winner));
        } else {
            new_state.outcome = "stalemate".to_string();
            new_state.event_log.push("Stalemate — draw!".to_string());
        }
    } else if new_state.half >= 100 {
        new_state.phase = "complete".to_string();
        new_state.outcome = "draw".to_string();
        new_state.event_log.push("50-move rule — draw.".to_string());
    }

    if new_state.phase != "complete" && position_repetition_count(&new_state) >= 3 {
        new_state.phase = "complete".to_string();
        new_state.outcome = "draw".to_string();
        new_state
            .event_log
            .push("Threefold repetition - draw.".to_string());
    }

    // Trim event log to last 10 entries
    if new_state.event_log.len() > 10 {
        new_state.event_log.drain(0..new_state.event_log.len() - 10);
    }

    (new_state, 1.0, true)
}

// ─── CPU player (minimax α-β, depth 3) ───────────────────────────────────────

fn eval(board: &[Option<Piece>]) -> i32 {
    board
        .iter()
        .flatten()
        .map(|p| {
            let v = PIECE_VAL[p.k as usize];
            if p.c == WHITE {
                v
            } else {
                -v
            }
        })
        .sum()
}

fn alphabeta(
    board: &[Option<Piece>],
    castling: &[bool; 4],
    ep: Option<u8>,
    to_move: u8,
    depth: u8,
    mut alpha: i32,
    mut beta: i32,
) -> i32 {
    let mut pseudo = Vec::with_capacity(40);
    for (i, p) in board.iter().enumerate() {
        if p.as_ref().map(|x| x.c == to_move).unwrap_or(false) {
            gen_sq(board, i as u8, ep, castling, &mut pseudo);
        }
    }
    // Filter for legality
    let legal: Vec<Move> = pseudo
        .into_iter()
        .filter(|m| {
            let is_castle = board[m.from as usize]
                .as_ref()
                .map(|p| p.k == KING)
                .unwrap_or(false)
                && (file_of(m.to) - file_of(m.from)).unsigned_abs() == 2;
            if is_castle && in_check(board, to_move) {
                return false;
            }
            if is_castle {
                let mid = make_sq((file_of(m.from) + file_of(m.to)) / 2, rank_of(m.from));
                if attacked(board, mid, 1 - to_move) {
                    return false;
                }
            }
            let (nb, _, _) = do_move(board, castling, ep, m);
            !in_check(&nb, to_move)
        })
        .collect();

    if legal.is_empty() {
        return if in_check(board, to_move) {
            if to_move == WHITE {
                -100_000
            } else {
                100_000
            }
        } else {
            0
        };
    }
    if depth == 0 {
        return eval(board);
    }

    let maximise = to_move == WHITE;
    let mut best = if maximise { i32::MIN } else { i32::MAX };

    for m in &legal {
        let (nb, nc, ne) = do_move(board, castling, ep, m);
        let val = alphabeta(&nb, &nc, ne, 1 - to_move, depth - 1, alpha, beta);
        if maximise {
            if val > best {
                best = val;
            }
            if val > alpha {
                alpha = val;
            }
        } else {
            if val < best {
                best = val;
            }
            if val < beta {
                beta = val;
            }
        }
        if beta <= alpha {
            break;
        }
    }
    best
}

fn is_same_side_backtrack(state: &ChessState, m: &Move) -> bool {
    if state.move_history.len() < 2 {
        return false;
    }

    let previous_same_side = &state.move_history[state.move_history.len() - 2];
    parse_uci(previous_same_side)
        .map(|prev| prev.from == m.to && prev.to == m.from)
        .unwrap_or(false)
}

pub fn cpu_move(state: &ChessState) -> Option<String> {
    let legal = legal_move_structs(state);
    if legal.is_empty() {
        return None;
    }

    const DEPTH: u8 = 3;
    let maximise = state.to_move == WHITE;

    let candidate_moves: Vec<&Move> = if legal.iter().any(|m| !is_same_side_backtrack(state, m)) {
        legal
            .iter()
            .filter(|m| !is_same_side_backtrack(state, m))
            .collect()
    } else {
        legal.iter().collect()
    };

    let mut best_m = candidate_moves[0];
    let mut best_v = if maximise { i32::MIN } else { i32::MAX };

    for m in candidate_moves {
        let (nb, nc, ne) = do_move(&state.board, &state.castling, state.ep, m);
        let v = alphabeta(
            &nb,
            &nc,
            ne,
            1 - state.to_move,
            DEPTH - 1,
            i32::MIN,
            i32::MAX,
        );
        if (maximise && v > best_v) || (!maximise && v < best_v) {
            best_v = v;
            best_m = m;
        }
    }
    Some(move_to_uci(best_m))
}

// ─── LLM prompt & parse ───────────────────────────────────────────────────────

fn piece_char(p: &Piece) -> char {
    let ch = match p.k {
        KING => 'K',
        QUEEN => 'Q',
        ROOK => 'R',
        BISHOP => 'B',
        KNIGHT => 'N',
        _ => 'P',
    };
    if p.c == WHITE {
        ch
    } else {
        ch.to_ascii_lowercase()
    }
}

pub fn format_prompt(state: &ChessState) -> String {
    // Build 8-rank board display
    let mut rows = Vec::new();
    for rank in (0..8i8).rev() {
        let mut row = format!("{} |", rank + 1);
        for file in 0..8i8 {
            let sq = make_sq(file, rank);
            let ch = state.board[sq as usize]
                .as_ref()
                .map(piece_char)
                .unwrap_or('.');
            row.push(' ');
            row.push(ch);
        }
        rows.push(row);
    }
    rows.push("  +-----------------".to_string());
    rows.push("    a b c d e f g h".to_string());
    let board_str = rows.join("\n");

    let color_str = if state.to_move == WHITE {
        "White"
    } else {
        "Black"
    };
    let legal_strs = legal_moves(state);
    let moves_str = if legal_strs.len() > 40 {
        format!(
            "{} … ({} total)",
            legal_strs[..40].join(", "),
            legal_strs.len()
        )
    } else {
        legal_strs.join(", ")
    };

    let last5: Vec<&String> = state
        .move_history
        .iter()
        .rev()
        .take(5)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();

    format!(
        "You are playing Chess as {color_str}. Uppercase = White, lowercase = Black.\n\n\
         {board_str}\n\n\
         To move: {color_str}  |  Full move: {}  |  50-move clock: {}\n\
         Recent moves: {}\n\n\
         LEGAL MOVES (UCI format, e.g. e2e4): {moves_str}\n\n\
         Reply with EXACTLY ONE legal move in UCI format and nothing else.\n\
         Move:",
        state.full,
        state.half,
        if last5.is_empty() {
            "—".to_string()
        } else {
            last5
                .iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        },
        moves_str = moves_str,
    )
}

pub fn parse_action(response: &str, state: &ChessState) -> String {
    let legal = legal_moves(state);
    if legal.is_empty() {
        return String::new();
    }

    let lower = response.trim().to_lowercase();

    // First try: parse each whitespace-separated token as UCI
    for word in lower.split_whitespace() {
        let w = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        // Try UCI parse → normalize → check legality
        if let Some(m) = parse_uci(w) {
            let uci = move_to_uci(&m);
            if legal.contains(&uci) {
                return uci;
            }
        }
        if legal.iter().any(|l| l == w) {
            return w.to_string();
        }
    }

    // Second try: scan 4-5 char windows that look like UCI
    for i in 0..lower.len().saturating_sub(3) {
        for len in [5usize, 4] {
            if i + len > lower.len() {
                continue;
            }
            let candidate = &lower[i..i + len];
            if let Some(m) = parse_uci(candidate) {
                let uci = move_to_uci(&m);
                if legal.contains(&uci) {
                    return uci;
                }
            }
        }
    }

    // Fallback: first legal move
    legal.into_iter().next().unwrap_or_default()
}

// ─── Starting position ────────────────────────────────────────────────────────

pub fn new_state(white_player: &str, black_player: &str) -> ChessState {
    let mut board = vec![None; 64];
    let setup: [(u8, u8); 8] = [
        (0, ROOK),
        (1, KNIGHT),
        (2, BISHOP),
        (3, QUEEN),
        (4, KING),
        (5, BISHOP),
        (6, KNIGHT),
        (7, ROOK),
    ];
    for (file, kind) in setup {
        board[make_sq(file as i8, 0) as usize] = Some(Piece { c: WHITE, k: kind });
        board[make_sq(file as i8, 7) as usize] = Some(Piece { c: BLACK, k: kind });
    }
    for file in 0..8i8 {
        board[make_sq(file, 1) as usize] = Some(Piece { c: WHITE, k: PAWN });
        board[make_sq(file, 6) as usize] = Some(Piece { c: BLACK, k: PAWN });
    }
    let mut state = ChessState {
        board,
        to_move: WHITE,
        castling: [true; 4],
        ep: None,
        half: 0,
        full: 1,
        phase: "playing".to_string(),
        outcome: "pending".to_string(),
        white_player: white_player.to_string(),
        black_player: black_player.to_string(),
        move_history: Vec::new(),
        position_history: Vec::new(),
        turn_number: 0,
        event_log: Vec::new(),
    };
    state.position_history.push(position_key(&state));
    state
}

// ─── State persistence ────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<ChessState, String> {
    let pool = try_get_score_pool()?;
    let json = sqlx::query_scalar::<_, String>(
        "SELECT state_json FROM colosseum_match_states WHERE match_id = ?",
    )
    .bind(match_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("load chess state: {e}"))?;
    serde_json::from_str(&json).map_err(|e| format!("deserialize chess: {e}"))
}

pub async fn save_state(match_id: &str, s: &ChessState) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let json = serde_json::to_string(s).map_err(|e| format!("serialize chess: {e}"))?;
    sqlx::query(
        "INSERT INTO colosseum_match_states (match_id, state_json, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(match_id) DO UPDATE
         SET state_json = excluded.state_json, updated_at = excluded.updated_at",
    )
    .bind(match_id)
    .bind(&json)
    .execute(pool)
    .await
    .map_err(|e| format!("save chess state: {e}"))?;
    Ok(())
}

// ─── Utility ──────────────────────────────────────────────────────────────────

/// Convert a UCI move string to human-readable text (for event log / display).
pub fn uci_to_display(uci: &str) -> String {
    if uci.len() < 4 {
        return uci.to_string();
    }
    let from = &uci[0..2];
    let to = &uci[2..4];
    if uci.len() >= 5 {
        let promo_name = match uci.chars().nth(4).unwrap_or('q') {
            'q' | 'Q' => "Queen",
            'r' | 'R' => "Rook",
            'b' | 'B' => "Bishop",
            _ => "Knight",
        };
        format!("{from}-{to} (promotes to {promo_name})")
    } else {
        format!("{from}-{to}")
    }
}

/// Render a compact FEN-like board string for logging.
pub fn board_fen_row(state: &ChessState) -> String {
    let mut parts = Vec::new();
    for rank in (0..8i8).rev() {
        let mut row = String::new();
        for file in 0..8i8 {
            let sq = make_sq(file, rank);
            row.push(
                state.board[sq as usize]
                    .as_ref()
                    .map(piece_char)
                    .unwrap_or('.'),
            );
        }
        parts.push(row);
    }
    parts.join("/")
}
