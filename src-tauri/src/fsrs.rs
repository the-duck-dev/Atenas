use crate::config::{FsrsConfig, DEFAULT_FSRS5_WEIGHTS};
use serde::{Deserialize, Serialize};

const FACTOR: f64 = 19.0 / 81.0;
const DECAY: f64 = -0.5;
const SECS_PER_DAY: i64 = 86_400;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct FsrsState {
    pub state: i64, // 0: New, 1: Learning, 2: Review, 3: Relearning
    pub stability: f64,
    pub difficulty: f64,
    pub due_timestamp: i64,
    pub last_review_timestamp: Option<i64>,
    pub elapsed_days: i64,
    pub scheduled_days: i64,
    pub reps: i64,
    pub lapses: i64,
}

impl Default for FsrsState {
    fn default() -> Self {
        Self {
            state: 0,
            stability: 0.0,
            difficulty: 0.0,
            due_timestamp: 0,
            last_review_timestamp: None,
            elapsed_days: 0,
            scheduled_days: 0,
            reps: 0,
            lapses: 0,
        }
    }
}

/// FSRS-5 power forgetting curve: R(t, S) = (1 + (19/81) * (t / S))^-0.5
pub fn retrievability(elapsed_days: f64, stability: f64) -> f64 {
    if stability <= 0.0 {
        return 0.0;
    }
    let t = elapsed_days.max(0.0);
    (1.0 + FACTOR * (t / stability)).powf(DECAY).clamp(0.0, 1.0)
}

/// Computes next interval in days for target retention R_d.
pub fn next_interval_days(stability: f64, desired_retention: f64, maximum_interval: i64) -> i64 {
    let r = desired_retention.clamp(0.70, 0.99);
    let raw = (stability / FACTOR) * (r.powf(1.0 / DECAY) - 1.0);
    (raw.round() as i64).clamp(1, maximum_interval.max(1))
}

fn weights(cfg: &FsrsConfig) -> [f64; 19] {
    if cfg.weights.len() == 19 {
        let mut arr = [0.0; 19];
        arr.copy_from_slice(&cfg.weights);
        arr
    } else {
        DEFAULT_FSRS5_WEIGHTS
    }
}

fn init_stability(w: &[f64; 19], rating: u8) -> f64 {
    let idx = (rating.clamp(1, 4) - 1) as usize;
    w[idx].max(0.1)
}

fn init_difficulty(w: &[f64; 19], rating: u8) -> f64 {
    let r = rating.clamp(1, 4) as f64;
    (w[4] - (w[5] * (r - 1.0)).exp() + 1.0).clamp(1.0, 10.0)
}

fn next_difficulty(w: &[f64; 19], d: f64, rating: u8) -> f64 {
    let r = rating.clamp(1, 4) as f64;
    let delta_d = -w[6] * (r - 3.0);
    let d_prime = d + delta_d * ((10.0 - d) / 9.0);
    let d0_easy = init_difficulty(w, 4);
    (w[7] * d0_easy + (1.0 - w[7]) * d_prime).clamp(1.0, 10.0)
}

fn next_recall_stability(w: &[f64; 19], d: f64, s: f64, r: f64, rating: u8) -> f64 {
    let hard_penalty = if rating == 2 { w[15] } else { 1.0 };
    let easy_bonus = if rating == 4 { w[16] } else { 1.0 };
    let mult = 1.0
        + w[8].exp()
            * (11.0 - d)
            * s.powf(-w[9])
            * ((w[10] * (1.0 - r)).exp() - 1.0)
            * hard_penalty
            * easy_bonus;
    (s * mult).max(0.1)
}

fn next_forget_stability(w: &[f64; 19], d: f64, s: f64, r: f64) -> f64 {
    let s_new = w[11]
        * d.powf(-w[12])
        * ((s + 1.0).powf(w[13]) - 1.0)
        * (w[14] * (1.0 - r)).exp();
    s_new.min(s).max(0.1)
}

fn short_term_stability(w: &[f64; 19], s: f64, rating: u8) -> f64 {
    let r = rating.clamp(1, 4) as f64;
    (s * (w[17] * (r - 3.0 + w[18])).exp()).max(0.1)
}

/// Deterministic FSRS-5 step given current state, rating (1..=4), timestamp, and config.
pub fn schedule_review(
    prev: FsrsState,
    rating: u8,
    now_secs: i64,
    cfg: &FsrsConfig,
) -> FsrsState {
    let w = weights(cfg);
    let rating = rating.clamp(1, 4);

    let elapsed_days = match prev.last_review_timestamp {
        Some(last) => ((now_secs - last).max(0) as f64 / SECS_PER_DAY as f64).floor() as i64,
        None => 0,
    };

    let (next_state, new_s, new_d, new_lapses) = if prev.state == 0 || prev.stability <= 0.0 {
        let s0 = init_stability(&w, rating);
        let d0 = init_difficulty(&w, rating);
        let st = if rating == 1 { 1 } else { 2 };
        let lapses = prev.lapses + if rating == 1 { 1 } else { 0 };
        (st, s0, d0, lapses)
    } else if elapsed_days == 0 && cfg.enable_short_term {
        let s_st = short_term_stability(&w, prev.stability, rating);
        let d_st = next_difficulty(&w, prev.difficulty, rating);
        let st = if rating == 1 { 3 } else { 2 };
        let lapses = prev.lapses + if rating == 1 { 1 } else { 0 };
        (st, s_st, d_st, lapses)
    } else {
        let r = retrievability(elapsed_days as f64, prev.stability);
        let d_next = next_difficulty(&w, prev.difficulty, rating);
        if rating == 1 {
            let s_f = next_forget_stability(&w, prev.difficulty, prev.stability, r);
            (3, s_f, d_next, prev.lapses + 1)
        } else {
            let s_r = next_recall_stability(&w, prev.difficulty, prev.stability, r, rating);
            (2, s_r, d_next, prev.lapses)
        }
    };

    let (scheduled_days, due_timestamp) = if rating == 1 {
        // Relearn in 10 minutes
        (0, now_secs + 600)
    } else {
        let days = next_interval_days(new_s, cfg.desired_retention, cfg.maximum_interval);
        (days, now_secs + days * SECS_PER_DAY)
    };

    FsrsState {
        state: next_state,
        stability: new_s,
        difficulty: new_d,
        due_timestamp,
        last_review_timestamp: Some(now_secs),
        elapsed_days,
        scheduled_days,
        reps: prev.reps + 1,
        lapses: new_lapses,
    }
}

/// Returns preview intervals in seconds for ratings [Again, Hard, Good, Easy].
pub fn preview_intervals_secs(prev: FsrsState, now_secs: i64, cfg: &FsrsConfig) -> [i64; 4] {
    [1, 2, 3, 4].map(|r| {
        let next = schedule_review(prev, r, now_secs, cfg);
        (next.due_timestamp - now_secs).max(60)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fsrs5_intervals_increase_with_rating_and_decrease_with_higher_retention() {
        let cfg90 = FsrsConfig::default();
        let mut cfg95 = FsrsConfig::default();
        cfg95.desired_retention = 0.95;

        let now = 1_700_000_000;
        let new_card = FsrsState::default();

        let good = schedule_review(new_card, 3, now, &cfg90);
        let easy = schedule_review(new_card, 4, now, &cfg90);
        assert!(easy.scheduled_days > good.scheduled_days);

        let good_95 = schedule_review(new_card, 3, now, &cfg95);
        assert!(good_95.scheduled_days <= good.scheduled_days);

        // Retrievability decays over time
        let r0 = retrievability(0.0, good.stability);
        let r10 = retrievability(10.0, good.stability);
        assert!((r0 - 1.0).abs() < 1e-6);
        assert!(r10 < r0 && r10 > 0.0);
    }
}
