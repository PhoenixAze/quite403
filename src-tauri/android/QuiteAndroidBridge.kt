package __PACKAGE_NAME__

import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.widget.Toast
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class QuiteAndroidBridge(private val context: Context) {

    private class PendingSave(
        val fileName: String,
        val mimeType: String,
        val stream: OutputStream,
        val mediaStoreUri: Uri?,
        val legacyFile: File?
    )

    private val activeSaves = ConcurrentHashMap<String, PendingSave>()

    private fun sanitizeFileName(raw: String?): String {
        val base = (raw ?: "quite-file").substringAfterLast('/').substringAfterLast('\\')
        val cleaned = base
            .filter { it.code >= 32 && it != '/' && it != '\\' }
            .trim()
            .take(120)
        return cleaned.ifEmpty { "quite-file" }
    }

    private fun sanitizeMimeType(raw: String?): String {
        val mime = (raw ?: "").trim().lowercase().substringBefore(';').trim()
        if (mime.isEmpty() || mime == "image/svg+xml" || mime == "text/html") {
            return "application/octet-stream"
        }
        return if (mime.contains('/')) mime else "application/octet-stream"
    }

    private fun uniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        for (i in 1..999) {
            val alt = File(dir, "$stem ($i)$ext")
            if (!alt.exists()) return alt
        }
        return File(dir, "$stem-${System.currentTimeMillis()}$ext")
    }

    @JavascriptInterface
    fun isAvailable(): Boolean = true

    @JavascriptInterface
    fun beginSave(rawFileName: String?, rawMimeType: String?): String {
        val safeName = sanitizeFileName(rawFileName)
        val safeMime = sanitizeMimeType(rawMimeType)
        val saveId = UUID.randomUUID().toString()

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                    put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
                    put(MediaStore.MediaColumns.RELATIVE_DIRECTORY, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return ""
                val stream = resolver.openOutputStream(uri)
                if (stream == null) {
                    resolver.delete(uri, null, null)
                    return ""
                }
                activeSaves[saveId] = PendingSave(safeName, safeMime, stream, uri, null)
                saveId
            } else {
                @Suppress("DEPRECATION")
                val publicDownloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                val targetDir = try {
                    if (!publicDownloads.exists()) publicDownloads.mkdirs()
                    if (publicDownloads.canWrite()) publicDownloads
                    else context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
                } catch (_: Exception) {
                    context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
                }
                if (!targetDir.exists()) targetDir.mkdirs()
                val file = uniqueFile(targetDir, safeName)
                val stream = FileOutputStream(file)
                activeSaves[saveId] = PendingSave(safeName, safeMime, stream, null, file)
                saveId
            }
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun writeChunk(saveId: String?, base64Chunk: String?): Boolean {
        if (saveId.isNullOrEmpty() || base64Chunk.isNullOrEmpty()) return false
        val pending = activeSaves[saveId] ?: return false
        return try {
            val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
            pending.stream.write(bytes)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun finishSave(saveId: String?): String {
        if (saveId.isNullOrEmpty()) return ""
        val pending = activeSaves.remove(saveId) ?: return ""
        return try {
            pending.stream.flush()
            pending.stream.close()

            val resultUri = if (pending.mediaStoreUri != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.IS_PENDING, 0)
                    }
                    context.contentResolver.update(pending.mediaStoreUri, values, null, null)
                }
                pending.mediaStoreUri.toString()
            } else {
                pending.legacyFile?.absolutePath ?: ""
            }

            if (resultUri.isNotEmpty()) {
                Handler(Looper.getMainLooper()).post {
                    Toast.makeText(context, "Saved to Downloads: ${pending.fileName}", Toast.LENGTH_SHORT).show()
                }
            }
            resultUri
        } catch (_: Exception) {
            cleanupFailed(pending)
            ""
        }
    }

    @JavascriptInterface
    fun abortSave(saveId: String?) {
        if (saveId.isNullOrEmpty()) return
        val pending = activeSaves.remove(saveId) ?: return
        cleanupFailed(pending)
    }

    private fun cleanupFailed(pending: PendingSave) {
        try {
            pending.stream.close()
        } catch (_: Exception) {
        }
        try {
            if (pending.mediaStoreUri != null) {
                context.contentResolver.delete(pending.mediaStoreUri, null, null)
            } else {
                pending.legacyFile?.delete()
            }
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun openSavedUri(uriString: String?, rawMimeType: String?): Boolean {
        if (uriString.isNullOrEmpty()) return false
        val uri = try {
            Uri.parse(uriString)
        } catch (_: Exception) {
            return false
        }
        if (uri.scheme != "content") return false
        val safeMime = sanitizeMimeType(rawMimeType)
        return try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, safeMime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: Exception) {
            false
        }
    }
}
