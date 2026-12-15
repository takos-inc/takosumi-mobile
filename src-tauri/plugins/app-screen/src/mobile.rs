use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::{
    BrowserViewRequest, BrowserViewResponse, CapabilitiesResponse, ClearProfileRequest,
    ClearProfileResponse, OpenClientRequest, OpenClientResponse, OpenRequest, OpenWebRequest,
    PendingActionResponse, PinShortcutResponse, RetireAppHomeProfileRequest,
    RetireAppHomeProfileResponse,
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_app_screen);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<AppScreen<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("com.takosumi.appscreen", "AppScreenPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_app_screen)?;
    Ok(AppScreen(handle))
}

pub struct AppScreen<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> AppScreen<R> {
    pub fn clear_profile(
        &self,
        payload: ClearProfileRequest,
    ) -> crate::Result<ClearProfileResponse> {
        self.0
            .run_mobile_plugin("clearProfile", payload)
            .map_err(Into::into)
    }

    pub fn retire_app_home_profile(
        &self,
        payload: RetireAppHomeProfileRequest,
    ) -> crate::Result<RetireAppHomeProfileResponse> {
        #[cfg(target_os = "android")]
        {
            self.0
                .run_mobile_plugin("retireAppHomeProfile", payload)
                .map_err(Into::into)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = payload;
            Err(crate::Error::InvalidRequest("App-home profile retirement is Android-only."))
        }
    }

    pub fn capabilities(&self) -> crate::Result<CapabilitiesResponse> {
        self.0
            .run_mobile_plugin("capabilities", ())
            .map_err(Into::into)
    }

    pub fn open(&self, payload: OpenRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("open", payload)
            .map_err(Into::into)
    }

    pub fn pin_shortcut(&self, payload: OpenRequest) -> crate::Result<PinShortcutResponse> {
        self.0
            .run_mobile_plugin("pinShortcut", payload)
            .map_err(Into::into)
    }

    pub fn open_client(&self, payload: OpenClientRequest) -> crate::Result<OpenClientResponse> {
        self.0
            .run_mobile_plugin("openClient", payload)
            .map_err(Into::into)
    }

    pub fn open_browser_view(
        &self,
        payload: BrowserViewRequest,
    ) -> crate::Result<BrowserViewResponse> {
        self.0
            .run_mobile_plugin("openBrowserView", payload)
            .map_err(Into::into)
    }

    pub fn open_web(&self, payload: OpenWebRequest) -> crate::Result<BrowserViewResponse> {
        self.0
            .run_mobile_plugin("openWeb", payload)
            .map_err(Into::into)
    }

    pub fn show_shell(&self) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("showShell", ())
            .map_err(Into::into)
    }

    pub fn take_pending_action(&self) -> crate::Result<PendingActionResponse> {
        self.0
            .run_mobile_plugin("takePendingAction", ())
            .map_err(Into::into)
    }
}
