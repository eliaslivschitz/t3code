package com.t3tools.t3code.plus.control

object WebAppIntentResolver {
    fun resolveApp(
        schemeId: String?,
        launch: WebAppLaunches.Launch?,
        registeredLookup: (String) -> LocalPages.WebApp?,
    ): LocalPages.WebApp? {
        if (launch == null) return schemeId?.takeIf(LocalPages::isValidId)?.let(registeredLookup)
        val registered = registeredLookup(launch.appId)
        val page = launch.page ?: return registered
        return LocalPages.WebApp(
            id = launch.appId,
            title = launch.title?.takeIf { it.isNotBlank() } ?: registered?.title ?: launch.appId,
            page = page,
            themeColor = launch.themeColor?.takeIf { it.isNotBlank() } ?: registered?.themeColor ?: LocalPages.DEFAULT_THEME_COLOR,
            iconColor = registered?.iconColor ?: LocalPages.DEFAULT_ICON_COLOR,
            iconText = registered?.iconText,
            iconDataUrl = registered?.iconDataUrl,
            fullScreen = launch.fullScreen,
        )
    }

    fun canLoadHttpUrl(url: String, hasRegisteredApp: Boolean, internalCall: Boolean): Boolean =
        (hasRegisteredApp || internalCall) &&
            AndroidBridge.originRule(url) != null &&
            url.length <= 2048
}
