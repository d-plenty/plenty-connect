package family.plenty.connect.app

import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import family.plenty.ui.PlentyDialogs

/**
 * Signing in to the server's web page with this phone, like WhatsApp Web. Opened by a plentyconnect://signin
 * link: from the scanner in this app, or the phone's camera. Asks first, saying exactly what it means, then tells
 * the server yes. The server only takes that from an admin's phone, and only the page that showed the code gets in.
 */
class SignInActivity : ConnectBaseActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.setBackgroundColor(0)
        val link = intent.data ?: return finish()
        if (savedInstanceState == null) ask(link)
    }

    private fun ask(link: Uri) {
        val client = Api.client(this)
        val code = link.getQueryParameter("q")
        val server = link.getQueryParameter("s")
        when {
            !client.isJoined -> return say(getString(R.string.cn_signin_not_joined))
            code.isNullOrEmpty() || !Regex("^[A-Za-z0-9_-]{12}\\.[A-Za-z0-9_-]{24}$").matches(code) -> return say(getString(R.string.cn_failed, link.toString().take(40)))
            server != null && client.serverId != null && server != client.serverId -> return say(getString(R.string.cn_signin_other_server, client.serverName ?: ""))
        }
        PlentyDialogs.show(
            this,
            title = getString(R.string.cn_signin_title),
            message = getString(R.string.cn_signin_body, client.personName ?: ""),
            yes = getString(R.string.cn_signin_yes),
            onYes = {
                Api.call(this, "POST", "/api/v1/qr/approve", Api.obj("code" to code)) { out, problem ->
                    say(if (out != null) getString(R.string.cn_signin_done) else getString(R.string.cn_failed, problem ?: "?"))
                }
            },
            no = getString(R.string.cn_signin_no),
            onNo = { finish() },
        )?.setOnCancelListener { finish() }
    }

    private fun say(text: String) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show()
        finish()
    }
}
