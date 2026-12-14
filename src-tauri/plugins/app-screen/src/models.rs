use serde::{Deserialize, Serialize};

/// Legacy app screens keep their existing browsing profile. Web homes and
/// Android app-home requests can explicitly select an isolated UUID profile.
pub const SHARED_PROFILE: &str = "shared";

const KEY_MAX_LENGTH: usize = 512;
const TITLE_MAX_CHARS: usize = 128;
pub(crate) const URL_MAX_LENGTH: usize = 8 * 1024;
/// Base64 of a 192px PNG is far below this; anything larger is not an icon.
const ICON_PNG_MAX_LENGTH: usize = 512 * 1024;
const SCOPE_MAX_LENGTH: usize = 512;
/// Every known Takosumi instance's Accounts and instance origins.
const ACCOUNTS_ORIGINS_MAX: usize = 32;
const CLIENT_NAME_MAX_CHARS: usize = 64;
const CLIENT_LINK_MAX_LENGTH: usize = 2_048;
const CLIENT_IDENTIFIER_MAX_LENGTH: usize = 155;

/// Takosumi Mobile's own application id; a declared native app is never it.
const OWN_APP_ID: &str = "com.takosumi";

/// Hosts the Tauri shell serves its own UI and IPC from; never an app screen.
/// Any other `*.localhost` name is refused too (Tauri's custom protocols).
pub const SHELL_HOSTS: &[&str] = &["tauri.localhost", "ipc.localhost", "asset.localhost"];

/// Custom schemes a native app link may not use. Mirror of
/// `INTERFACE_CLIENT_BLOCKED_SCHEMES` in takosumi `contract/interface-clients.ts`
/// (tests/app-screen-isolation.test.ts keeps them equal).
pub const BLOCKED_CLIENT_SCHEMES: &[&str] = &[
    "http",
    "https",
    "javascript",
    "vbscript",
    "data",
    "file",
    "filesystem",
    "blob",
    "about",
    "content",
    "intent",
    "android-app",
    "takosumi",
    "tel",
    "callto",
    "sms",
    "smsto",
    "mms",
    "mmsto",
    "mailto",
    "facetime",
    "facetime-audio",
    "facetime-prompt",
    "facetime-audio-prompt",
    "itms",
    "itmss",
    "itms-apps",
    "itms-appss",
    "itms-services",
    "itms-beta",
    "market",
    "app-settings",
    "app-prefs",
    "prefs",
    "shortcuts",
    "x-web-search",
    "x-safari-http",
    "x-safari-https",
    "googlechrome",
    "googlechromes",
    "googlechrome-x-callback",
    "firefox",
    "firefox-focus",
    "focus",
    "microsoft-edge",
    "microsoft-edge-http",
    "microsoft-edge-https",
    "opera",
    "opera-http",
    "opera-https",
    "touch-http",
    "touch-https",
    "brave",
    "duckduckgo",
    "ddgquicklink",
    "samsunginternet",
    "yandexbrowser-open-url",
    "firefox-klar",
    "onionhttp",
    "onionhttps",
    "ws",
    "wss",
    "ftp",
];

/// The declared native app an app screen's bar offers ("{name}で開く").
/// A verified one carries its links; an unverified one carries none, and the
/// bar sends the person to the shell's chooser, which asks first.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BannerClient {
    pub name: String,
    pub verified: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub universal_link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub key: String,
    pub url: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_png: Option<String>,
    pub profile: String,
    /// Web-home mode opens Takosumi and app sites with standard Web navigation.
    #[serde(default)]
    pub web_home: bool,
    /// The Takosumi origins (the instance's Accounts and the instance itself).
    /// The screen shows only their sign-in pages; the rest goes to the
    /// browser view.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub accounts_origins: Vec<String>,
    /// (instance, account) the last page is remembered for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(default)]
    pub resume: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<BannerClient>,
}

impl OpenRequest {
    /// Re-checks the shell's request before any native view is created.
    pub fn validate(&self) -> crate::Result<()> {
        if self.profile != SHARED_PROFILE
            && (!is_isolated_profile(&self.profile)
                || (!self.web_home && !self.is_android_isolated_app_home()))
        {
            return Err(crate::Error::InvalidRequest(
                "Only Web homes may select an isolated browsing profile.",
            ));
        }
        if self.key.trim().is_empty() || self.key.len() > KEY_MAX_LENGTH {
            return Err(crate::Error::InvalidRequest("App screen key is invalid."));
        }
        if !self.web_home && self.profile == SHARED_PROFILE && self.key.starts_with("app-home:") {
            return Err(crate::Error::InvalidRequest("An app-home screen requires its isolated profile."));
        }
        if self.title.chars().count() > TITLE_MAX_CHARS {
            return Err(crate::Error::InvalidRequest("App screen title is too long."));
        }
        if self
            .icon_png
            .as_ref()
            .is_some_and(|icon| icon.len() > ICON_PNG_MAX_LENGTH)
        {
            return Err(crate::Error::InvalidRequest("App screen icon is too large."));
        }
        if !is_launchable_url(&self.url) {
            return Err(crate::Error::InvalidRequest(
                "Only https URLs can be opened in an app screen.",
            ));
        }
        if self.web_home
            && (self.client.is_some()
                || !(is_web_home_url(&self.url)
                    || (!self.resume && is_web_home_install_url(&self.url))))
        {
            return Err(crate::Error::InvalidRequest(
                "A Web home must be an https site root or validated /install handoff without a native client.",
            ));
        }
        if self.web_home {
            let origin = tauri::Url::parse(&self.url).unwrap().origin().ascii_serialization();
            let expected = if self.profile == SHARED_PROFILE {
                format!("web-home:{origin}")
            } else {
                format!("web-home:{}:{origin}", self.profile)
            };
            if self.key != expected {
                return Err(crate::Error::InvalidRequest("The Web home profile does not match its screen identity."));
            }
        }
        if self.accounts_origins.len() > ACCOUNTS_ORIGINS_MAX
            || self
                .accounts_origins
                .iter()
                .any(|origin| !is_https_origin(origin))
        {
            return Err(crate::Error::InvalidRequest(
                "The Takosumi origins must be at most 32 https origins.",
            ));
        }
        if self.scope.as_deref().is_some_and(|scope| !is_valid_scope(scope)) {
            return Err(crate::Error::InvalidRequest("App screen scope is invalid."));
        }
        if let Some(client) = &self.client {
            client.validate()?;
        }
        Ok(())
    }

    fn is_android_isolated_app_home(&self) -> bool {
        #[cfg(target_os = "android")]
        {
            let prefix = format!("app-home:{}:", self.profile);
            self.key
                .strip_prefix(&prefix)
                .is_some_and(is_lower_hex_digest)
                && self.scope.as_deref().is_some_and(is_lower_hex_digest)
        }
        #[cfg(not(target_os = "android"))]
        {
            false
        }
    }
}

fn is_lower_hex_digest(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Retire Android app-home browsing identities without deleting their cookies.
/// When `profile` is omitted, every isolated app-home profile owned by `scope`
/// in this process is retired (including profiles opened before a WebView reload).
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetireAppHomeProfileRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    pub scope: String,
}

impl RetireAppHomeProfileRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if self.profile.as_deref().is_some_and(|p| !is_isolated_profile(p))
            || !is_lower_hex_digest(&self.scope)
        {
            return Err(crate::Error::InvalidRequest("An isolated app-home profile and scope are required."));
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetireAppHomeProfileResponse {
    pub retired: bool,
}

impl BannerClient {
    pub fn validate(&self) -> crate::Result<()> {
        if !is_client_name(&self.name) {
            return Err(crate::Error::InvalidRequest("Native app name is invalid."));
        }
        let has_links = self.package.is_some()
            || self.app_link.is_some()
            || self.universal_link.is_some()
            || self.open.is_some();
        if !self.verified {
            // An unverified app opens only from the chooser, after asking.
            return if has_links {
                Err(crate::Error::InvalidRequest(
                    "An unverified native app carries no links.",
                ))
            } else {
                Ok(())
            };
        }
        check_links(
            self.package.as_deref(),
            self.app_link.as_deref(),
            self.universal_link.as_deref(),
            self.open.as_deref(),
        )
    }
}

/// `open_client`: hand the screen to its declared native app.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenClientRequest {
    pub platform: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub universal_link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<String>,
}

impl OpenClientRequest {
    pub fn validate(&self) -> crate::Result<()> {
        match self.platform.as_str() {
            "android" => {
                if self.universal_link.is_some() || self.package.is_none() {
                    return Err(crate::Error::InvalidRequest(
                        "An Android native app needs its package and no universal link.",
                    ));
                }
            }
            "ios" => {
                if self.package.is_some() || self.app_link.is_some() {
                    return Err(crate::Error::InvalidRequest(
                        "An iOS native app takes a universal link or a custom scheme.",
                    ));
                }
            }
            _ => return Err(crate::Error::InvalidRequest("Unknown platform.")),
        }
        check_links(
            self.package.as_deref(),
            self.app_link.as_deref(),
            self.universal_link.as_deref(),
            self.open.as_deref(),
        )
    }
}

fn check_links(
    package: Option<&str>,
    app_link: Option<&str>,
    universal_link: Option<&str>,
    open: Option<&str>,
) -> crate::Result<()> {
    if app_link.is_none() && universal_link.is_none() && open.is_none() {
        return Err(crate::Error::InvalidRequest("A native app needs a link."));
    }
    if package.is_some_and(|package| !is_android_package(package)) {
        return Err(crate::Error::InvalidRequest("Android package is invalid."));
    }
    if app_link.is_some() && package.is_none() {
        return Err(crate::Error::InvalidRequest(
            "An App Link opens only with its package.",
        ));
    }
    for link in [app_link, universal_link].into_iter().flatten() {
        if !is_https_link(link) {
            return Err(crate::Error::InvalidRequest(
                "Native app links must be https.",
            ));
        }
    }
    if open.is_some_and(|open| !is_custom_scheme_link(open)) {
        return Err(crate::Error::InvalidRequest(
            "This custom scheme cannot be opened.",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenClientResponse {
    /// `opened` or `not_installed`.
    pub result: String,
}

/// `open_browser_view`: Custom Tabs on Android, `SFSafariViewController` on iOS.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserViewRequest {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toolbar_color: Option<String>,
}

impl BrowserViewRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if !is_launchable_url(&self.url) {
            return Err(crate::Error::InvalidRequest(
                "Only https URLs can be opened in the browser view.",
            ));
        }
        if self
            .toolbar_color
            .as_deref()
            .is_some_and(|color| !is_hex_color(color))
        {
            return Err(crate::Error::InvalidRequest("Toolbar color is invalid."));
        }
        Ok(())
    }
}

/// `open_web`: the phone's own browser, never an app that claims the link.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWebRequest {
    pub url: String,
}

impl OpenWebRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if !is_launchable_url(&self.url) {
            return Err(crate::Error::InvalidRequest(
                "Only https URLs can be opened in the browser.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserViewResponse {
    /// `browser-view`, or `browser` when no Custom Tabs browser is installed.
    pub result: String,
}

/// `take_pending_action`: what an app screen's bar left for the shell.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingActionResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<PendingAction>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAction {
    pub kind: String,
    pub key: String,
    pub url: String,
    pub reason: String,
}

/// https, a host, no user info (`https://bank.example@evil.example`), and not
/// one of the Tauri shell's own hosts.
pub fn is_launchable_url(raw: &str) -> bool {
    if raw.len() > URL_MAX_LENGTH {
        return false;
    }
    match tauri::Url::parse(raw.trim()) {
        Ok(url) => {
            url.scheme() == "https"
                && url
                    .host_str()
                    .is_some_and(|host| !host.is_empty() && !is_shell_host(host))
                && url.username().is_empty()
                && url.password().is_none()
        }
        Err(_) => false,
    }
}

pub fn is_isolated_profile(raw: &str) -> bool {
    raw.len() == 36 && raw.bytes().enumerate().all(|(index, value)| match index {
        8 | 13 | 18 | 23 => value == b'-',
        14 => value == b'4',
        19 => matches!(value, b'8' | b'9' | b'a' | b'b'),
        _ => value.is_ascii_digit() || matches!(value, b'a'..=b'f'),
    })
}

pub fn is_web_home_url(raw: &str) -> bool {
    is_launchable_url(raw) && tauri::Url::parse(raw).is_ok_and(|url| {
        url.path() == "/" && url.query().is_none() && url.fragment().is_none()
    })
}

const INSTALL_HANDOFF_MAX_LENGTH: usize = 4_096;
const UNSAFE_RETURN_URI_SCHEMES: &[&str] = &[
    "javascript",
    "data",
    "vbscript",
    "blob",
    "file",
    "about",
    "filesystem",
    "view-source",
    "http",
    "intent",
    "content",
    "mailto",
    "tel",
    "sms",
    "facetime",
    "itms",
    "itms-apps",
    "itms-services",
    "market",
    "app-settings",
    "prefs",
    "shortcuts",
    "ftp",
    "ws",
    "wss",
    "takosumi",
    "web+takosumi",
];

fn has_unsafe_install_bytes(value: &str) -> bool {
    value.bytes().any(|b| b <= 0x1f || b == 0x7f)
}

fn is_canonical_repo_dir_path(value: &str) -> bool {
    if value.is_empty()
        || value.trim() != value
        || value.len() > 1_024
        || value.starts_with('/')
        || value.starts_with("./")
        || value.ends_with('/')
        || value.contains('\\')
        || value.contains('\0')
        || (value.len() >= 2 && value.as_bytes()[0].is_ascii_alphabetic() && value.as_bytes()[1] == b':')
    {
        return false;
    }
    if value == "." {
        return true;
    }
    !value
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
}

fn is_valid_handoff_product(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && value.trim() == value
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b':' | b'-')
        })
}

fn is_valid_handoff_nonce(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value.trim() == value
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_handoff_return_uri(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 2_048
        || value.trim() != value
        || has_unsafe_install_bytes(value)
    {
        return false;
    }
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    let scheme = url.scheme();
    if UNSAFE_RETURN_URI_SCHEMES.contains(&scheme) {
        return false;
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    if scheme == "https" {
        return url.host_str().is_some_and(|h| !h.is_empty());
    }
    let Some((prefix_scheme, rest)) = value.split_once("://") else {
        return false;
    };
    if !prefix_scheme.eq_ignore_ascii_case(scheme) || rest.is_empty() {
        return false;
    }
    url.host_str().is_some_and(|h| !h.is_empty()) || !url.path().trim_start_matches('/').is_empty()
}

fn is_valid_https_git_url(value: &str) -> bool {
    if value.is_empty()
        || value.trim() != value
        || !value.starts_with("https://")
        || value.len() > 2_048
        || has_unsafe_install_bytes(value)
        || value["https://".len()..]
            .split(['/', '?', '#', '\\'])
            .next()
            .is_some_and(|authority| authority.contains('@'))
    {
        return false;
    }
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str().is_some_and(|h| !h.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() != "/"
        && url.path().len() > 1
}

/// Validates a packed OpenTofu/Takosumi `git::https://...[//subdir][?ref=...]` source
/// and returns `(has_subdir, has_ref)`.
fn parse_packed_source(value: &str) -> Option<(bool, bool)> {
    if value.is_empty()
        || value.trim() != value
        || value.len() > 2_048
        || has_unsafe_install_bytes(value)
    {
        return None;
    }
    let rest = value.strip_prefix("git::")?;
    if rest.contains('#') {
        return None;
    }
    let (base_and_subdir, has_ref) = if let Some((base, query)) = rest.split_once('?') {
        let mut pairs = tauri::Url::parse(&format!("https://placeholder.invalid/?{query}"))
            .ok()?
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect::<Vec<_>>();
        if pairs.len() != 1 {
            return None;
        }
        let (key, ref_val) = pairs.pop()?;
        if key != "ref"
            || ref_val.is_empty()
            || ref_val.trim() != ref_val
            || ref_val.len() > 512
            || has_unsafe_install_bytes(&ref_val)
        {
            return None;
        }
        (base, true)
    } else {
        (rest, false)
    };
    if !base_and_subdir.starts_with("https://") {
        return None;
    }
    let after_scheme = &base_and_subdir["https://".len()..];
    let (git_part, has_subdir) = if let Some(idx) = after_scheme.find("//") {
        let split_at = "https://".len() + idx;
        let subdir = &base_and_subdir[split_at + 2..];
        if !is_canonical_repo_dir_path(subdir) {
            return None;
        }
        (&base_and_subdir[..split_at], true)
    } else {
        (base_and_subdir, false)
    };
    if !is_valid_https_git_url(git_part) {
        return None;
    }
    Some((has_subdir, has_ref))
}

/// Strictly validates a same-origin Takosumi `/install?...` handoff URL against
/// the 9-parameter app-handoff whitelist. Allowed for WebHome opens only when
/// `resume == false`.
pub fn is_web_home_install_url(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > INSTALL_HANDOFF_MAX_LENGTH
        || raw.trim() != raw
        || has_unsafe_install_bytes(raw)
        || !is_launchable_url(raw)
    {
        return false;
    }
    let Ok(url) = tauri::Url::parse(raw) else {
        return false;
    };
    if url.path() != "/install" || url.fragment().is_some() {
        return false;
    }
    let Some(query) = url.query() else {
        return false;
    };
    if query.is_empty() {
        return false;
    }
    let mut seen = std::collections::HashSet::new();
    let mut has_source = false;
    let mut source_has_subdir = false;
    let mut source_has_ref = false;
    let mut has_git = false;
    let mut has_ref = false;
    let mut has_path = false;
    let mut has_product = false;
    let mut has_return_uri = false;
    let mut has_nonce = false;
    for (key, value) in url.query_pairs() {
        let key = key.as_ref();
        let value = value.as_ref();
        if !seen.insert(key.to_owned()) {
            return false;
        }
        if value.is_empty()
            || value.len() > INSTALL_HANDOFF_MAX_LENGTH
            || value.trim() != value
            || has_unsafe_install_bytes(value)
        {
            return false;
        }
        match key {
            "source" => {
                let Some((sub, r)) = parse_packed_source(value) else {
                    return false;
                };
                has_source = true;
                source_has_subdir = sub;
                source_has_ref = r;
            }
            "git" => {
                if !is_valid_https_git_url(value) {
                    return false;
                }
                has_git = true;
            }
            "ref" => {
                if value.len() > 512 {
                    return false;
                }
                has_ref = true;
            }
            "name" => {
                if value.len() > 96 {
                    return false;
                }
            }
            "sourcePath" => {
                if !is_canonical_repo_dir_path(value) {
                    return false;
                }
            }
            "path" => {
                if !is_canonical_repo_dir_path(value) {
                    return false;
                }
                has_path = true;
            }
            "product" => {
                if !is_valid_handoff_product(value) {
                    return false;
                }
                has_product = true;
            }
            "return_uri" => {
                if !is_valid_handoff_return_uri(value) {
                    return false;
                }
                has_return_uri = true;
            }
            "handoff_nonce" => {
                if !is_valid_handoff_nonce(value) {
                    return false;
                }
                has_nonce = true;
            }
            _ => return false,
        }
    }
    if has_source == has_git {
        return false;
    }
    if (source_has_subdir && has_path) || (source_has_ref && has_ref) {
        return false;
    }
    if has_product != has_return_uri {
        return false;
    }
    if has_nonce && !has_product {
        return false;
    }
    true
}

pub fn web_home_root_url(raw: &str) -> Option<String> {
    if !is_web_home_url(raw) && !is_web_home_install_url(raw) {
        return None;
    }
    tauri::Url::parse(raw)
        .ok()
        .map(|url| format!("{}/", url.origin().ascii_serialization()))
}

fn is_shell_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    SHELL_HOSTS.contains(&host.as_str()) || host.ends_with(".localhost")
}

/// Exactly an https origin (`https://host[:port]`), as `URL.origin` writes it.
pub fn is_https_origin(raw: &str) -> bool {
    match tauri::Url::parse(raw) {
        Ok(url) => {
            url.scheme() == "https"
                && is_launchable_url(raw)
                && url.origin().ascii_serialization() == raw
        }
        Err(_) => false,
    }
}

fn is_valid_scope(scope: &str) -> bool {
    !scope.is_empty()
        && scope.len() <= SCOPE_MAX_LENGTH
        && !scope.chars().any(|character| character.is_control())
}

fn is_client_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= CLIENT_NAME_MAX_CHARS
        && !trimmed.chars().any(|character| {
            character.is_control()
                || matches!(character, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
        })
}

/// An Android applicationId (`com.example.app`), never Takosumi Mobile's own.
pub fn is_android_package(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > CLIENT_IDENTIFIER_MAX_LENGTH {
        return false;
    }
    if raw.eq_ignore_ascii_case(OWN_APP_ID) {
        return false;
    }
    let segments: Vec<&str> = raw.split('.').collect();
    segments.len() >= 2
        && segments.iter().all(|segment| {
            let mut characters = segment.chars();
            characters
                .next()
                .is_some_and(|first| first.is_ascii_alphabetic())
                && characters.all(|character| character.is_ascii_alphanumeric() || character == '_')
        })
}

/// A publisher-domain https link (universal link / App Link).
pub fn is_https_link(raw: &str) -> bool {
    raw.len() <= CLIENT_LINK_MAX_LENGTH && is_launchable_url(raw)
}

/// A custom-scheme link whose scheme is not one Takosumi refuses.
pub fn is_custom_scheme_link(raw: &str) -> bool {
    if raw.len() > CLIENT_LINK_MAX_LENGTH
        || raw
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return false;
    }
    let Some((scheme, _)) = raw.split_once(':') else {
        return false;
    };
    let mut characters = scheme.chars();
    let well_formed = (2..=32).contains(&scheme.len())
        && characters
            .next()
            .is_some_and(|first| first.is_ascii_lowercase())
        && characters.all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '+' | '.' | '-')
        });
    well_formed && !BLOCKED_CLIENT_SCHEMES.contains(&scheme)
}

fn is_hex_color(raw: &str) -> bool {
    raw.len() == 7
        && raw.starts_with('#')
        && raw[1..].chars().all(|character| character.is_ascii_hexdigit())
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilitiesResponse {
    pub pin_shortcut: bool,
    #[serde(default)]
    pub clear_profile: bool,
    #[serde(default)]
    pub recover_profile: bool,
    #[serde(default)]
    pub permission_prompts: bool,
}

/// A separate user-confirmed restart of one ended browser generation. The
/// normal open command never grants this consent or erases saved site data.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoverProfileRequest {
    pub open: OpenRequest,
    pub generation: String,
}

impl RecoverProfileRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if !self.open.web_home
            || !is_isolated_profile(&self.open.profile)
            || !is_web_home_url(&self.open.url)
        {
            return Err(crate::Error::InvalidRequest(
                "Browser recovery requires an isolated Web home.",
            ));
        }
        self.open.validate()?;
        if !self.generation.parse::<u64>().is_ok_and(|generation| {
            generation > 0 && generation.to_string() == self.generation
        }) {
            return Err(crate::Error::InvalidRequest(
                "Browser recovery generation is invalid.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverProfileResponse {
    pub reopened: bool,
}

/// Explicitly clear one isolated Web connection, never the legacy shared jar.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClearProfileRequest {
    pub profile: String,
    pub key: String,
}

impl ClearProfileRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if !is_isolated_profile(&self.profile) || self.key.len() > KEY_MAX_LENGTH {
            return Err(crate::Error::InvalidRequest(
                "Only an isolated Web connection can be cleared.",
            ));
        }
        let prefix = format!("web-home:{}:", self.profile);
        let origin = self
            .key
            .strip_prefix(&prefix)
            .ok_or(crate::Error::InvalidRequest(
                "The Web connection does not match its browsing profile.",
            ))?;
        if !is_https_origin(origin) {
            return Err(crate::Error::InvalidRequest(
                "The Web connection identity is invalid.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearProfileResponse {
    pub cleared: bool,
}

/// Which runtime callback a held permission prompt is waiting on. Shared by
/// the browser-process protocol and the App's prompt surface.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    /// A Chrome permission prompt (`on_show_permission_prompt`).
    Prompt,
    /// A camera/microphone media access request.
    Media,
}

/// The App's answer to a held permission prompt.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionDecision {
    Allow,
    Deny,
}

/// One site permission prompt the profile's browser is holding for the
/// App's answer. `prompt_id` is only unique inside its profile; the pair is
/// the App-side identifier.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPermission {
    pub profile: String,
    pub prompt_id: u64,
    pub origin: String,
    pub kind: PermissionKind,
    pub permissions: u32,
}

/// The App's answer to one held prompt. The decision reaches the browser's
/// held callback; a prompt already gone on the browser side is retired
/// without one.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvePermissionRequest {
    pub profile: String,
    pub prompt_id: u64,
    pub decision: PermissionDecision,
}

impl ResolvePermissionRequest {
    pub fn validate(&self) -> crate::Result<()> {
        if !is_isolated_profile(&self.profile) || self.prompt_id == 0 {
            return Err(crate::Error::InvalidRequest(
                "A browser permission answer needs its held prompt.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinShortcutResponse {
    pub requested: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_requires_an_isolated_web_home_origin_and_exact_generation() {
        let profile = "10448f17-8fb9-40b9-a690-4d3aaafc4e31";
        let mut recovery = RecoverProfileRequest {
            open: request("https://sumi.example/", profile),
            generation: "1".into(),
        };
        recovery.open.key = format!("web-home:{profile}:https://sumi.example");
        assert!(recovery.validate().is_err());
        recovery.open.web_home = true;
        recovery.validate().unwrap();
        recovery.open.url = "https://different.example/".into();
        assert!(recovery.validate().is_err());
        recovery.open.url = "https://sumi.example/".into();
        for generation in ["", "0", "01", "+1", "-1", "18446744073709551616"] {
            recovery.generation = generation.into();
            assert!(recovery.validate().is_err(), "{generation}");
        }
        recovery.generation = "1".into();
        recovery.open.profile = SHARED_PROFILE.into();
        recovery.open.key = "web-home:https://sumi.example".into();
        assert!(recovery.validate().is_err());
        recovery.open.web_home = false;
        recovery.open.key = "app:cap:web".into();
        recovery.open.validate().unwrap(); // valid legacy request, never recovery
        assert!(recovery.validate().is_err());
    }

    #[test]
    fn clear_profile_targets_never_include_shared_or_another_connection() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../clear-profile-cases.json")).unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let request = ClearProfileRequest {
                profile: case["profile"].as_str().unwrap().into(),
                key: case["key"].as_str().unwrap().into(),
            };
            assert_eq!(
                request.validate().is_ok(),
                case["valid"].as_bool().unwrap(),
                "{case}"
            );
        }
    }

    fn request(url: &str, profile: &str) -> OpenRequest {
        OpenRequest {
            key: "app:cap:web".into(),
            url: url.into(),
            title: "App".into(),
            icon_png: None,
            profile: profile.into(),
            web_home: false,
            accounts_origins: Vec::new(),
            scope: None,
            resume: false,
            client: None,
        }
    }

    #[test]
    fn profiles_validate_the_shared_table_and_never_reassign_legacy_screens() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../profile-cases.json")).unwrap();
        for item in cases["cases"].as_array().unwrap() {
            let profile = item["profile"].as_str().unwrap();
            let valid = item["valid"].as_bool().unwrap();
            let mut home = request("https://sumi.example/", profile);
            home.web_home = true;
            home.key = if profile == SHARED_PROFILE { "web-home:https://sumi.example".into() }
                else { format!("web-home:{profile}:https://sumi.example") };
            assert_eq!(home.validate().is_ok(), valid, "{profile:?}");
            home.web_home = false;
            assert_eq!(home.validate().is_ok(), profile == SHARED_PROFILE);
        }
    }

    #[test]
    fn isolated_app_home_identity_is_android_only_and_never_falls_back_to_shared() {
        let profile = "10448f17-8fb9-40b9-a690-4d3aaafc4e31";
        let target = "a".repeat(64);
        let connection = "b".repeat(64);
        let mut app = request("https://app.example/", profile);
        app.key = format!("app-home:{profile}:{target}");
        app.scope = Some(connection);
        assert_eq!(app.validate().is_ok(), cfg!(target_os = "android"));

        app.scope = Some("B".repeat(64));
        assert!(app.validate().is_err());
        app.scope = Some("b".repeat(64));
        app.key = format!("app-home:{profile}:{}", "A".repeat(64));
        assert!(app.validate().is_err());
        app.key = format!("app-home:{profile}:{target}");
        app.profile = SHARED_PROFILE.into();
        assert!(app.validate().is_err());
    }

    #[test]
    fn web_home_requires_a_site_root_and_keeps_the_legacy_default() {
        let mut home = request("https://sumi.example/", "shared");
        home.web_home = true;
        home.key = "web-home:https://sumi.example".into();
        assert!(home.validate().is_ok());
        for url in ["https://sumi.example/?token=secret", "https://sumi.example/#token", "https://sumi.example/sign-in", "https://ipc.localhost/"] {
            home.url = url.into();
            assert!(home.validate().is_err(), "{url}");
        }
        let legacy: OpenRequest = serde_json::from_str(r#"{"key":"old","url":"https://app.example/","title":"Old","profile":"shared"}"#).unwrap();
        assert!(!legacy.web_home);
        assert!(legacy.validate().is_ok());
    }

    #[test]
    fn web_home_install_handoff_validates_shared_table_and_requires_non_resume() {
        let profile = "10448f17-8fb9-40b9-a690-4d3aaafc4e31";
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../web-home-install-cases.json")).unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let url = case["url"].as_str().unwrap();
            let valid = case["valid"].as_bool().unwrap();
            assert_eq!(is_web_home_install_url(url), valid, "{url}");
            if let Ok(parsed) = tauri::Url::parse(url) {
                let origin = parsed.origin().ascii_serialization();
                let mut open = request(url, profile);
                open.web_home = true;
                open.key = format!("web-home:{profile}:{origin}");
                open.resume = false;
                if is_web_home_url(url) {
                    assert!(open.validate().is_ok(), "root {url}");
                } else {
                    assert_eq!(open.validate().is_ok(), valid, "open {url}");
                    open.resume = true;
                    assert!(open.validate().is_err(), "resume must reject install {url}");
                }
            }
        }
        let install = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git";
        let mut cross_origin = request(install, profile);
        cross_origin.web_home = true;
        cross_origin.key = format!("web-home:{profile}:https://other.example");
        assert!(cross_origin.validate().is_err());

        let mut recovery = RecoverProfileRequest {
            open: request(install, profile),
            generation: "1".into(),
        };
        recovery.open.web_home = true;
        recovery.open.key = format!("web-home:{profile}:https://app.takosumi.com");
        assert!(recovery.validate().is_err());
        assert_eq!(
            web_home_root_url(install).as_deref(),
            Some("https://app.takosumi.com/")
        );
    }

    fn verified_client() -> BannerClient {
        BannerClient {
            name: "Yurucommu".into(),
            verified: true,
            package: Some("com.yurucommu".into()),
            app_link: None,
            universal_link: None,
            open: Some("yurucommu://connect?host_url=https%3A%2F%2Fyc.example".into()),
        }
    }

    #[test]
    fn only_https_urls_in_the_shared_profile_open() {
        assert!(request("https://app.example/", SHARED_PROFILE).validate().is_ok());
        assert!(request("http://app.example/", SHARED_PROFILE).validate().is_err());
        assert!(request("https://u@app.example/", SHARED_PROFILE).validate().is_err());
        assert!(request("takosumi://app?url=x", SHARED_PROFILE).validate().is_err());
        assert!(request("javascript:alert(1)", SHARED_PROFILE).validate().is_err());
        assert!(request("https://app.example/", "per-app").validate().is_err());
    }

    #[test]
    fn the_shells_own_hosts_never_open() {
        for url in [
            "https://tauri.localhost/",
            "https://ipc.localhost/plugin%3Aapp-screen%7Copen",
            "https://asset.localhost/x",
            "https://TAURI.localhost./",
            "https://custom-protocol.localhost/",
        ] {
            assert!(!is_launchable_url(url), "{url}");
            assert!(request(url, SHARED_PROFILE).validate().is_err(), "{url}");
        }
        // Plain localhost (a development server) is not the shell.
        assert!(is_launchable_url("https://localhost:8443/"));
    }

    #[test]
    fn the_accounts_origin_scope_and_banner_client_are_rechecked() {
        let mut ok = request("https://app.example/", SHARED_PROFILE);
        ok.accounts_origins = vec![
            "https://accounts.example".into(),
            "https://takosumi.example".into(),
        ];
        ok.scope = Some("https://takosumi.example|sub_1".into());
        ok.resume = true;
        ok.client = Some(verified_client());
        assert!(ok.validate().is_ok());

        for origin in [
            "https://accounts.example/",
            "https://accounts.example/path",
            "http://accounts.example",
            "https://u@accounts.example",
            "https://tauri.localhost",
            "https://ACCOUNTS.example",
        ] {
            let mut bad = request("https://app.example/", SHARED_PROFILE);
            bad.accounts_origins = vec![origin.into()];
            assert!(bad.validate().is_err(), "{origin}");
        }
        let mut too_many = request("https://app.example/", SHARED_PROFILE);
        too_many.accounts_origins = (0..33).map(|n| format!("https://a{n}.example")).collect();
        assert!(too_many.validate().is_err());
        let mut bad_scope = request("https://app.example/", SHARED_PROFILE);
        bad_scope.scope = Some("a\nb".into());
        assert!(bad_scope.validate().is_err());

        // An unverified app never carries links into the bar.
        let mut unverified = request("https://app.example/", SHARED_PROFILE);
        unverified.client = Some(BannerClient {
            verified: false,
            ..verified_client()
        });
        assert!(unverified.validate().is_err());
        unverified.client = Some(BannerClient {
            name: "未確認のアプリ".into(),
            verified: false,
            package: None,
            app_link: None,
            universal_link: None,
            open: None,
        });
        assert!(unverified.validate().is_ok());
        let mut spoofed = request("https://app.example/", SHARED_PROFILE);
        spoofed.client = Some(BannerClient {
            name: "Chat\u{202E}exe".into(),
            ..verified_client()
        });
        assert!(spoofed.validate().is_err());
    }

    fn client(platform: &str) -> OpenClientRequest {
        OpenClientRequest {
            platform: platform.into(),
            package: None,
            app_link: None,
            universal_link: None,
            open: None,
        }
    }

    #[test]
    fn native_app_requests_name_a_real_app_and_a_safe_link() {
        let android = OpenClientRequest {
            package: Some("com.yurucommu".into()),
            app_link: Some("https://open.yurucommu.example/connect#host_url=x".into()),
            open: Some("yurucommu://connect?host_url=x".into()),
            ..client("android")
        };
        assert!(android.validate().is_ok());
        let ios = OpenClientRequest {
            universal_link: Some("https://open.yurucommu.example/connect".into()),
            open: Some("yurucommu://connect".into()),
            ..client("ios")
        };
        assert!(ios.validate().is_ok());

        // Android needs its package; iOS has none; one link at least.
        assert!(OpenClientRequest {
            open: Some("yurucommu://x".into()),
            ..client("android")
        }
        .validate()
        .is_err());
        assert!(OpenClientRequest {
            package: Some("com.yurucommu".into()),
            open: Some("yurucommu://x".into()),
            ..client("ios")
        }
        .validate()
        .is_err());
        assert!(OpenClientRequest {
            package: Some("com.yurucommu".into()),
            ..client("android")
        }
        .validate()
        .is_err());
        assert!(client("windows").validate().is_err());

        for package in ["com.takosumi", "COM.TAKOSUMI", "nodots", "1com.x", "com..x", "com.x-y"] {
            let request = OpenClientRequest {
                package: Some(package.into()),
                open: Some("yurucommu://x".into()),
                ..client("android")
            };
            assert!(request.validate().is_err(), "{package}");
        }
        for open in [
            "takosumi://oauth/callback?code=x",
            "intent://x#Intent;scheme=yurucommu;end",
            "javascript:alert(1)",
            "https://x.example/",
            "tel:+81",
            "itms-services://?action=download-manifest",
            "googlechrome://evil.example",
            "Yurucommu://x",
            "yurucommu://x y",
            "y://short-scheme",
            "noscheme",
        ] {
            let request = OpenClientRequest {
                package: Some("com.yurucommu".into()),
                open: Some(open.into()),
                ..client("android")
            };
            assert!(request.validate().is_err(), "{open}");
        }
        for link in ["http://open.example/", "https://u@open.example/", "https://ipc.localhost/"] {
            let request = OpenClientRequest {
                universal_link: Some(link.into()),
                ..client("ios")
            };
            assert!(request.validate().is_err(), "{link}");
        }
    }

    #[test]
    fn the_browser_view_opens_https_pages_only() {
        let view = |url: &str, color: Option<&str>| BrowserViewRequest {
            url: url.into(),
            toolbar_color: color.map(Into::into),
        };
        assert!(view("https://accounts.google.com/", Some("#151517")).validate().is_ok());
        assert!(view("https://accounts.google.com/", None).validate().is_ok());
        assert!(view("http://accounts.google.com/", None).validate().is_err());
        assert!(view("file:///etc/hosts", None).validate().is_err());
        assert!(view("https://tauri.localhost/", None).validate().is_err());
        assert!(view("https://a.example/", Some("red")).validate().is_err());
        assert!(view("https://a.example/", Some("#12345g")).validate().is_err());
        let web = |url: &str| OpenWebRequest { url: url.into() };
        assert!(web("https://a.example/").validate().is_ok());
        assert!(web("http://a.example/").validate().is_err());
        assert!(web("https://ipc.localhost/").validate().is_err());
    }

    #[test]
    fn retire_app_home_profile_accepts_specific_profile_or_scope_wide_retirement() {
        let scope = "a".repeat(64);
        let profile = "11111111-1111-4111-8111-111111111111".to_string();
        assert!(RetireAppHomeProfileRequest {
            profile: Some(profile.clone()),
            scope: scope.clone(),
        }
        .validate()
        .is_ok());
        assert!(RetireAppHomeProfileRequest {
            profile: None,
            scope: scope.clone(),
        }
        .validate()
        .is_ok());
        assert!(RetireAppHomeProfileRequest {
            profile: Some("shared".into()),
            scope: scope.clone(),
        }
        .validate()
        .is_err());
        assert!(RetireAppHomeProfileRequest {
            profile: None,
            scope: "not-a-digest".into(),
        }
        .validate()
        .is_err());
    }
}
