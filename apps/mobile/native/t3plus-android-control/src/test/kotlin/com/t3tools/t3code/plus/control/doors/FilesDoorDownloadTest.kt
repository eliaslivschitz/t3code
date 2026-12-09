package com.t3tools.t3code.plus.control.doors

import android.webkit.CookieManager
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class FilesDoorDownloadTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun sendsWebViewCookiesOnlyToTheTrustedServer() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("first"))
            server.enqueue(MockResponse().setBody("second"))
            server.start()
            val url = server.url("/file").toString()
            CookieManager.getInstance().setCookie(url, "session=secret")

            FilesDoor.download(url, File(folder.root, "untrusted"), null, "https://t3.example")
            assertNull(server.takeRequest().getHeader("Cookie"))

            FilesDoor.download(url, File(folder.root, "trusted"), null, server.url("/").toString())
            assertEquals("session=secret", server.takeRequest().getHeader("Cookie"))
        }
    }
}
