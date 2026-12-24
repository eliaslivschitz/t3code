package com.t3tools.t3code.plus.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LocalPagesTest {
    private val context = RuntimeEnvironment.getApplication()

    private fun opened(path: String) = LocalPages.openPrivateOrBundledStream(context, path)!!.second.reader().use { it.readText() }

    @Test
    fun aCopyOfTheStudioOpensOnlyWhileItIsNewerAndThisAppCanRunIt() {
        val page = opened("sound-studio/")
        val (built, native) = Regex("""content="(\S+Z);native=(\d+)"""").find(page)!!.destructured
        fun opens(stamp: String): Boolean {
            LocalPages.writeFile(context, "sound-studio/index.html", page.replace("$built;native=$native", stamp) + COPY)
            return opened("sound-studio/").endsWith(COPY).also { assertEquals(it, LocalPages.pushedStudio(context) != null) }
        }
        assertTrue(opens("2999-01-01T00:00:00Z;native=$native"))
        assertFalse(opens("2999-01-01T00:00:00Z;native=9999"))
        assertFalse(opens("$built;native=$native"))
        assertFalse(opens("2020-01-01T00:00:00Z;native=$native"))
        assertFalse(opens("no stamp"))
    }

    private companion object {
        const val COPY = "<!-- copy -->"
    }
}
