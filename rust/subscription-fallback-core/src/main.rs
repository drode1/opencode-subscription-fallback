#![forbid(unsafe_code)]

use std::io::{self, BufRead, Write};
use subscription_fallback_core::{
    MINIMUM_COOLDOWN_MS, RouteRequest, codex_reset, retry_delay, route,
};

const PROTOCOL: &str = "v1";

fn main() {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let response = match line {
            Ok(line) => handle_request(&line),
            Err(_) => error_response("invalid UTF-8 request"),
        };
        let _ = writeln!(stdout, "{response}");
        let _ = stdout.flush();
    }
}

fn handle_request(line: &str) -> String {
    let mut fields = line.split('\t');
    if fields.next() != Some(PROTOCOL) {
        return error_response("unsupported protocol");
    }
    match fields.next() {
        Some("ping") if fields.next().is_none() => {
            ok_response("ping", &[&MINIMUM_COOLDOWN_MS.to_string()])
        }
        Some("route") => route_request(fields),
        Some("retry-delay") => retry_request(fields),
        Some("codex-reset") => reset_request(fields),
        Some(_) => error_response("unsupported command"),
        None => error_response("missing command"),
    }
}

fn bool_field(value: Option<&str>) -> Option<bool> {
    match value {
        Some("0") => Some(false),
        Some("1") => Some(true),
        _ => None,
    }
}

fn route_request<'a>(mut fields: impl Iterator<Item = &'a str>) -> String {
    let (Some(provider), Some(transport), Some(kind), Some(method), Some(origin), Some(path)) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return error_response("missing route fields");
    };
    let Some(has_search) = bool_field(fields.next()) else {
        return error_response("invalid search flag");
    };
    let Some(has_credentials) = bool_field(fields.next()) else {
        return error_response("invalid credentials flag");
    };
    if fields.next().is_some() {
        return error_response("unexpected route fields");
    }
    match route(RouteRequest {
        provider_id: provider,
        transport,
        kind,
        method,
        origin,
        path,
        has_search,
        has_credentials,
    }) {
        Some(value) => ok_response("route", &[value]),
        None => none_response("route"),
    }
}

fn retry_request<'a>(mut fields: impl Iterator<Item = &'a str>) -> String {
    let Some(now) = parse_i64(fields.next()) else {
        return error_response("invalid retry time");
    };
    let values = [
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ];
    if fields.next().is_some() {
        return error_response("unexpected retry fields");
    }
    let value = retry_delay(now, values[0], values[1], values[2], values[3], values[4]);
    ok_response("retry-delay", &[&value.to_string()])
}

fn reset_request<'a>(mut fields: impl Iterator<Item = &'a str>) -> String {
    let Some(now) = parse_i64(fields.next()) else {
        return error_response("invalid reset time");
    };
    let values = [
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ];
    if fields.next().is_some() {
        return error_response("unexpected reset fields");
    }
    let value = codex_reset(
        now, values[0], values[1], values[2], values[3], values[4], values[5],
    );
    ok_response("codex-reset", &[&value.to_string()])
}

fn parse_i64(value: Option<&str>) -> Option<i64> {
    value?.parse().ok()
}

fn ok_response(command: &str, fields: &[&str]) -> String {
    format!("{PROTOCOL}\tok\t{command}\t{}", fields.join("\t"))
}

fn none_response(command: &str) -> String {
    format!("{PROTOCOL}\tnone\t{command}")
}

fn error_response(message: &str) -> String {
    format!("{PROTOCOL}\terror\t{message}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_routes_a_request() {
        assert_eq!(
            handle_request(
                "v1\troute\topencode-go\thttp\tprimary\tPOST\thttps://opencode.ai\t/inference/go/v1/messages\t0\t0"
            ),
            "v1\tok\troute\tgo"
        );
    }
}
