package app.heartchart.terminal

import android.app.Activity
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.util.zip.ZipFile
import kotlin.concurrent.thread

@InvokeArg
class InstallArgs {
    lateinit var version: String
}

@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo) =
        if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners?.toSet()
        else info.signatures?.toSet()

    @Suppress("DEPRECATION")
    private fun code(info: PackageInfo) =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

    @Suppress("DEPRECATION")
    private fun validate(file: File, version: String) {
        val pm = activity.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
                    else PackageManager.GET_SIGNATURES
        val installed = pm.getPackageInfo(activity.packageName, flags)
        val apk = requireNotNull(pm.getPackageArchiveInfo(file.absolutePath, flags))
        require(apk.packageName == installed.packageName && apk.versionName == version)
        require(code(apk) > code(installed))
        val app = requireNotNull(apk.applicationInfo)
        require(app.minSdkVersion <= Build.VERSION.SDK_INT)
        require((app.flags and ApplicationInfo.FLAG_DEBUGGABLE) ==
            (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE))
        val current = signers(installed)
        require(!current.isNullOrEmpty() && signers(apk) == current)
        ZipFile(file).use { zip ->
            require(Build.SUPPORTED_ABIS.any { zip.getEntry("lib/$it/libheartchart_lib.so") != null })
        }
    }

    @Command
    fun install(invoke: Invoke) {
        val args = invoke.parseArgs(InstallArgs::class.java)
        // No caller-supplied path or URL. Validate the private, verified file
        // off the UI thread before requesting any installation permission.
        thread(name = "heartchart-package-check") {
            try {
                val file = File(activity.cacheDir, "updates/package.apk")
                validate(file, args.version)
                val allowed = activity.packageManager.canRequestPackageInstalls()
                val intent = if (allowed) {
                    val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
                    Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } else {
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
                }
                activity.runOnUiThread {
                    try {
                        activity.startActivity(intent)
                        invoke.resolveObject(mapOf("status" to if (allowed) "prompt" else "permission"))
                    } catch (_: Exception) {
                        invoke.reject("Android installer unavailable")
                    }
                }
            } catch (_: Exception) {
                invoke.reject("Incompatible APK")
            }
        }
    }
}
