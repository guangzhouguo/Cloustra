//! Finish source denial through the original native turn interruption path.
use std::sync::Arc;
use std::time::Duration;
use crate::session::session::Session;
use codex_protocol::protocol::{ErrorEvent, EventMsg, WarningEvent};
use tokio_util::sync::CancellationToken;

pub(crate) async fn stop(session: &Arc<Session>, turn_id: &str, cancellation: &CancellationToken, message: &str) {
    session.interrupt_turn_with_warning(
        turn_id,
        EventMsg::Warning(WarningEvent { message: message.to_owned() }),
        Some(ErrorEvent { message: message.to_owned(), codex_error_info: None, misalignment: None }),
    ).await;
    // The native interrupt runs separately: awaiting the current task's full
    // shutdown here would deadlock. Wait only for its cancellation signal.
    if tokio::time::timeout(Duration::from_secs(5), cancellation.cancelled()).await.is_err() {
        cancellation.cancel();
    }
}
