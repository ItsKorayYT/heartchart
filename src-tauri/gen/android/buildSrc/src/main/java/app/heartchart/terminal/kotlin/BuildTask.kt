import java.io.File
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.logging.LogLevel
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction
import javax.inject.Inject
import org.gradle.process.ExecOperations

abstract class BuildTask : DefaultTask() {
    @get:Inject
    abstract val execOperations: ExecOperations

    @Input
    var rootDirRel: String? = null
    @Input
    var projectDir: String? = null
    @Input
    var target: String? = null
    @Input
    var release: Boolean? = null

    private fun abiForTarget(targetName: String): String? = when (targetName) {
        "aarch64" -> "arm64-v8a"
        "armv7" -> "armeabi-v7a"
        "i686" -> "x86"
        "x86_64" -> "x86_64"
        else -> null
    }

    @TaskAction
    fun assemble() {
        val rootDirRel = rootDirRel ?: throw GradleException("rootDirRel cannot be null")
        val target = target ?: throw GradleException("target cannot be null")
        val release = release ?: throw GradleException("release cannot be null")

        // Development-only fast path: when `scripts/build-android.mjs` already compiled the exact
        // debug native library and linked it into jniLibs, skip the redundant second Node/Tauri/Cargo
        // round-trip. Never enabled for release builds or direct Gradle/Tauri invocations.
        if (!release && System.getenv("HEARTCHART_SKIP_GRADLE_RUST_BUILD") == "1") {
            val abi = abiForTarget(target)
            if (abi != null) {
                val prebuilt = File(projectDir, "src/main/jniLibs/$abi/libheartchart_lib.so")
                if (prebuilt.exists() && prebuilt.length() > 0L) {
                    logger.lifecycle("Reusing freshly built debug native library at ${prebuilt.path} (HEARTCHART_SKIP_GRADLE_RUST_BUILD=1)")
                    return
                }
            }
        }

        val executable = System.getenv("HEARTCHART_NPM")?.takeIf { it.isNotBlank() }
            ?: if (Os.isFamily(Os.FAMILY_WINDOWS)) "npm.cmd" else "npm"

        execOperations.exec {
            workingDir(File(projectDir, rootDirRel))
            executable(executable)
            args("run", "native", "--", "android", "android-studio-script")
            if (logger.isEnabled(LogLevel.DEBUG)) {
                args("-vv")
            } else if (logger.isEnabled(LogLevel.INFO)) {
                args("-v")
            }
            if (release) {
                args("--release")
            }
            args(listOf("--target", target))
        }.assertNormalExitValue()
    }
}
