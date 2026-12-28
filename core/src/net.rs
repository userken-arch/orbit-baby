//! Turn-scoped HTTP. The model and search workers run on ordinary threads.
//! Dropping an in-flight future releases a stopped turn, even at a silent peer.
use crate::server::Panel;
use axum::body::Bytes;
use reqwest::{Client, RequestBuilder, Response};
use std::{
    future::Future,
    io::{self, Read},
    time::Duration,
};

pub fn client(timeout: u64) -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(timeout))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("orbit-baby/0.1")
        .build()
        .map_err(|_| "Could not start the HTTP client.".into())
}

impl Panel {
    pub fn wait<F: Future>(&self, pending: F) -> Result<F::Output, String> {
        self.runtime.block_on(async {
            tokio::pin!(pending);
            loop {
                if self.stopped() {
                    return Err("Stopped.".into());
                }
                tokio::select! {
                    _ = self.out.closed() => return Err("Stopped.".into()),
                    result = &mut pending => return Ok(result),
                    // A phone stop can arrive without closing the connection.
                    _ = tokio::time::sleep(Duration::from_millis(50)) => {}
                }
            }
        })
    }

    pub fn fetch(&self, request: RequestBuilder) -> Option<Response> {
        self.wait(async { request.send().await }).ok()?.ok()
    }

    pub fn body(&self, response: Response) -> impl Read + '_ {
        Body {
            panel: self,
            response,
            pending: Bytes::new(),
        }
    }
}

struct Body<'a> {
    panel: &'a Panel,
    response: Response,
    pending: Bytes,
}

impl Read for Body<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        while self.pending.is_empty() {
            let chunk = self
                .panel
                .wait(self.response.chunk())
                .map_err(io::Error::other)?
                .map_err(|_| io::Error::other("Connection lost."))?;
            let Some(bytes) = chunk else {
                return Ok(0);
            };
            self.pending = bytes;
        }
        let n = buf.len().min(self.pending.len());
        buf[..n].copy_from_slice(&self.pending.split_to(n));
        Ok(n)
    }
}
