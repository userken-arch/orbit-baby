#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turn_idle_begins_and_finishes() {
        let mut machine = TurnMachine::default();
        let turn = machine.begin().unwrap();
        assert_eq!(machine.phase(), Phase::Running);
        assert!(machine.finish(turn));
        assert_eq!(machine.phase(), Phase::Idle);
    }

    #[test]
    fn turn_busy_rejects_second_request() {
        let mut machine = TurnMachine::default();
        machine.begin().unwrap();
        assert_eq!(machine.begin(), Err(BeginError::Busy));
    }

    #[test]
    fn turn_stale_and_reused_approval_are_rejected() {
        let mut machine = TurnMachine::default();
        let first = machine.begin().unwrap();
        let question = machine.ask(first).unwrap();
        assert_eq!(machine.answer(TurnId(0), question, true), None);
        assert_eq!(machine.answer(first, question, true), Some(true));
        assert_eq!(machine.answer(first, question, true), None);
        assert!(machine.finish(first));
        let next = machine.begin().unwrap();
        assert_eq!(machine.answer(next, question, true), None);
    }

    #[test]
    fn turn_late_approval_after_stop_cannot_finish_next_turn() {
        let mut machine = TurnMachine::default();
        let old = machine.begin().unwrap();
        let question = machine.ask(old).unwrap();
        assert!(machine.stop(old));
        assert_eq!(machine.phase(), Phase::Stopped);
        assert_eq!(machine.answer(old, question, true), None);
        let next = machine.begin().unwrap();
        assert_ne!(old, next);
        assert_eq!(machine.answer(old, question, true), None);
        assert!(!machine.finish(old));
        assert_eq!(machine.phase(), Phase::Running);
        assert!(machine.finish(next));
    }

    #[test]
    fn turn_id_exhaustion_fails_closed_without_reusing_an_old_turn() {
        let mut machine = TurnMachine::default();
        machine.next_turn = u64::MAX;

        assert_eq!(machine.begin(), Err(BeginError::IdExhausted));
        assert_eq!(machine.phase(), Phase::Idle);
        assert_eq!(machine.active_turn, None);
    }

    #[test]
    fn turn_question_id_exhaustion_keeps_turn_running_without_reusing_a_question() {
        let mut machine = TurnMachine::default();
        let turn = machine.begin().unwrap();
        machine.next_question = u64::MAX;

        assert_eq!(machine.ask(turn), None);
        assert_eq!(machine.phase(), Phase::Running);
        assert_eq!(machine.active_question, None);
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Phase {
    Idle,
    Running,
    AwaitingApproval,
    Stopped,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BeginError {
    Busy,
    IdExhausted,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TurnId(u64);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct QuestionId(u64);

#[derive(Debug, Default)]
pub struct TurnMachine {
    phase: Phase,
    next_turn: u64,
    next_question: u64,
    active_turn: Option<TurnId>,
    active_question: Option<QuestionId>,
}

impl Default for Phase {
    fn default() -> Self {
        Self::Idle
    }
}

impl TurnMachine {
    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn begin(&mut self) -> Result<TurnId, BeginError> {
        if matches!(self.phase, Phase::Running | Phase::AwaitingApproval) {
            return Err(BeginError::Busy);
        }
        let next_turn = self
            .next_turn
            .checked_add(1)
            .ok_or(BeginError::IdExhausted)?;
        self.next_turn = next_turn;
        let id = TurnId(next_turn);
        self.active_turn = Some(id);
        self.active_question = None;
        self.phase = Phase::Running;
        Ok(id)
    }

    pub fn ask(&mut self, turn: TurnId) -> Option<QuestionId> {
        if self.active_turn != Some(turn) || self.phase != Phase::Running {
            return None;
        }
        let next_question = self.next_question.checked_add(1)?;
        self.next_question = next_question;
        let id = QuestionId(next_question);
        self.active_question = Some(id);
        self.phase = Phase::AwaitingApproval;
        Some(id)
    }

    pub fn answer(&mut self, turn: TurnId, question: QuestionId, allow: bool) -> Option<bool> {
        if self.active_turn != Some(turn)
            || self.active_question != Some(question)
            || self.phase != Phase::AwaitingApproval
        {
            return None;
        }
        self.active_question = None;
        self.phase = Phase::Running;
        Some(allow)
    }

    pub fn stop(&mut self, turn: TurnId) -> bool {
        if self.active_turn != Some(turn)
            || !matches!(self.phase, Phase::Running | Phase::AwaitingApproval)
        {
            return false;
        }
        self.active_question = None;
        self.phase = Phase::Stopped;
        true
    }

    pub fn finish(&mut self, turn: TurnId) -> bool {
        if self.active_turn != Some(turn) || !matches!(self.phase, Phase::Running | Phase::Stopped)
        {
            return false;
        }
        self.active_turn = None;
        self.active_question = None;
        self.phase = Phase::Idle;
        true
    }
}
pub mod acp;
use serde_json::{json, Value};
use std::time::Duration;
mod agents;
mod config;
mod hands;
mod model;
mod net;
mod process;
mod route;
mod router;
pub mod server;
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
const NO_KEY: &str = "No API key. Connect a model or an installed agent.";
fn http(timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("orbit-baby/0.1")
        .build()
        .map_err(|_| "Could not start the HTTP client.".into())
}
mod activity;
mod codex;
mod scripts;
mod search;
pub mod telegram;
