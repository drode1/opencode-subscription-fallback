#![forbid(unsafe_code)]

pub const MINIMUM_COOLDOWN_MS: i64 = 30 * 60 * 1_000;
const RETRY_BUFFER_MS: f64 = 30_000.0;
/// The largest time JavaScript keeps exactly. A later one is a broken hint, not a date.
const MAXIMUM_TIME_MS: f64 = 9_007_199_254_740_991.0;

pub struct RouteRequest<'a> {
    pub provider_id: &'a str,
    pub transport: &'a str,
    pub kind: &'a str,
    pub method: &'a str,
    pub origin: &'a str,
    pub path: &'a str,
    pub has_search: bool,
    pub has_credentials: bool,
}

pub fn route(request: RouteRequest<'_>) -> Option<&'static str> {
    if request.kind != "primary" || request.has_search || request.has_credentials {
        return None;
    }
    match request.transport {
        "http"
            if request.provider_id == "opencode-go"
                && request.method == "POST"
                && request.origin == "https://opencode.ai"
                && matches!(
                    request.path,
                    "/inference/go/v1/chat/completions"
                        | "/inference/go/v1/messages"
                        | "/inference/go/openai/v1/chat/completions"
                        | "/inference/go/openai/v1/responses"
                        | "/inference/go/anthropic/v1/messages"
                ) =>
        {
            Some("go")
        }
        "http"
            if request.provider_id == "openai"
                && request.method == "POST"
                && request.origin == "https://chatgpt.com"
                && request.path == "/backend-api/codex/responses" =>
        {
            Some("codex")
        }
        "ws" if request.provider_id == "openai"
            && request.origin == "wss://chatgpt.com"
            && request.path == "/backend-api/codex/responses" =>
        {
            Some("codex")
        }
        _ => None,
    }
}

fn parse(value: Option<&str>) -> Option<f64> {
    let value = value?;
    if value == "-" {
        None
    } else {
        value
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
    }
}

fn candidate(value: Option<f64>, unit: f64, now: f64) -> Option<f64> {
    let value = value?;
    if value >= 1e12 {
        Some(value - now)
    } else if value >= 1e9 {
        Some(value * 1_000.0 - now)
    } else {
        Some(value * unit)
    }
}

fn buffered(value: Option<f64>, now: f64) -> Option<i64> {
    let value = value?;
    let result = value.ceil() + RETRY_BUFFER_MS;
    (result >= 0.0 && now + result <= MAXIMUM_TIME_MS).then_some(result as i64)
}

pub fn retry_delay(
    now: i64,
    retry_after: Option<&str>,
    retry_after_ms: Option<&str>,
    retry_after_date_ms: Option<&str>,
    reset: Option<&str>,
    reset_ms: Option<&str>,
) -> i64 {
    let now_f = now as f64;
    let mut delay = MINIMUM_COOLDOWN_MS;
    for value in [
        candidate(parse(retry_after), 1_000.0, now_f),
        parse(retry_after_ms),
        parse(retry_after_date_ms).map(|date| date - now_f),
        candidate(parse(reset), 1_000.0, now_f),
        candidate(parse(reset_ms), 1.0, now_f),
    ] {
        if let Some(value) = buffered(value, now_f) {
            delay = delay.max(value);
        }
    }
    delay
}

fn extend(until: &mut f64, value: Option<f64>, base: f64) {
    let Some(seconds) = value else { return };
    let target = base + (seconds * 1_000.0).ceil();
    if seconds > 0.0 && target <= MAXIMUM_TIME_MS {
        *until = until.max(target);
    }
}

pub fn codex_reset(
    now: i64,
    resets_at: Option<&str>,
    resets_in_seconds: Option<&str>,
    primary_used: Option<&str>,
    primary_reset_at: Option<&str>,
    secondary_used: Option<&str>,
    secondary_reset_at: Option<&str>,
) -> i64 {
    let now_f = now as f64;
    let mut until = now_f + MINIMUM_COOLDOWN_MS as f64;
    extend(&mut until, parse(resets_at), 0.0);
    extend(&mut until, parse(resets_in_seconds), now_f);
    if parse(primary_used) == Some(100.0) {
        extend(&mut until, parse(primary_reset_at), 0.0);
    }
    if parse(secondary_used) == Some(100.0) {
        extend(&mut until, parse(secondary_reset_at), 0.0);
    }
    until as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_only_supported_subscription_requests() {
        assert_eq!(
            route(RouteRequest {
                provider_id: "opencode-go",
                transport: "http",
                kind: "primary",
                method: "POST",
                origin: "https://opencode.ai",
                path: "/inference/go/v1/messages",
                has_search: false,
                has_credentials: false,
            }),
            Some("go")
        );
        assert_eq!(
            route(RouteRequest {
                provider_id: "openai",
                transport: "http",
                kind: "primary",
                method: "POST",
                origin: "https://chatgpt.com",
                path: "/backend-api/codex/responses",
                has_search: false,
                has_credentials: false,
            }),
            Some("codex")
        );
        assert_eq!(
            route(RouteRequest {
                provider_id: "openai",
                transport: "ws",
                kind: "primary",
                method: "GET",
                origin: "wss://chatgpt.com",
                path: "/backend-api/codex/responses",
                has_search: false,
                has_credentials: false,
            }),
            Some("codex")
        );
        assert_eq!(
            route(RouteRequest {
                provider_id: "openai",
                transport: "http",
                kind: "primary",
                method: "POST",
                origin: "https://chatgpt.com",
                path: "/backend-api/codex/responses",
                has_search: true,
                has_credentials: false,
            }),
            None
        );
    }

    #[test]
    fn retry_delay_uses_the_largest_valid_hint() {
        assert_eq!(
            retry_delay(
                1_800_000_000_000,
                Some("3600.5"),
                Some("4000000"),
                None,
                None,
                None
            ),
            4_030_000
        );
        assert_eq!(
            retry_delay(
                1_800_000_000_000,
                Some("bad"),
                Some("1e100"),
                None,
                Some("1799999999"),
                None
            ),
            MINIMUM_COOLDOWN_MS
        );
    }

    #[test]
    fn hints_beyond_any_date_are_ignored() {
        let now = 1_800_000_000_000;
        for hint in ["1e13", "1e16", "9e18", "inf", "-1e19"] {
            let reset = codex_reset(now, Some(hint), Some(hint), None, None, None, None);
            assert_eq!(reset, now + MINIMUM_COOLDOWN_MS, "{hint}");
        }
        for hint in ["1e16", "9e18", "inf", "-1e19"] {
            let delay = retry_delay(
                now,
                Some(hint),
                Some(hint),
                Some(hint),
                Some(hint),
                Some(hint),
            );
            assert_eq!(delay, MINIMUM_COOLDOWN_MS, "{hint}");
        }
    }

    #[test]
    fn a_reset_is_never_earlier_than_the_provider_said() {
        let reset = codex_reset(0, None, Some("7200.0004"), None, None, None, None);
        assert_eq!(reset, 7_200_001);
    }

    #[test]
    fn codex_reset_keeps_the_longest_window() {
        assert_eq!(
            codex_reset(
                1_800_000_000_000,
                Some("1800007200"),
                Some("3600"),
                Some("100"),
                Some("1800003600"),
                Some("99"),
                Some("1800090000")
            ),
            1_800_007_200_000
        );
    }
}
