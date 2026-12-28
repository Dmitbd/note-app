package app.quietnotes.files

import android.app.Activity
import android.content.Intent
import android.provider.OpenableColumns
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.InputStreamReader
import java.util.concurrent.Executors

class TransferFilesModule : Module() {
  private val io = Executors.newSingleThreadExecutor()
  private var pending: Promise? = null
  private var output: String? = null
  private val request = 8021

  override fun definition() = ModuleDefinition {
    Name("TransferFiles")
    Constant("debug") {
      ((appContext.reactContext?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }
    AsyncFunction("pick") { filename: String?, contents: String?, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) promise.reject("E_PICK","Окно выбора недоступно",null)
      else activity.runOnUiThread {
        if (pending != null) {
          promise.reject("E_BUSY","Закончи выбор файла",null)
          return@runOnUiThread
        }
        pending = promise
        output = contents
        try {
          val intent = if (contents == null) Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
            else Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json").putExtra(Intent.EXTRA_TITLE, filename)
          activity.startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), request)
        } catch (_: Exception) {
          pending = null
          output = null
          promise.reject("E_PICK","Не удалось открыть выбор файла",null)
        }
      }
    }
    OnActivityResult { activity, event ->
      if (event.requestCode != request) return@OnActivityResult
      val promise = pending ?: return@OnActivityResult
      val json = output
      pending = null
      output = null
      if (event.resultCode != Activity.RESULT_OK) {
        promise.resolve(null)
        return@OnActivityResult
      }
      val uri = event.data?.data
      if (uri == null || uri.scheme != "content") {
        promise.reject("E_URI","Не удалось получить доступ к файлу",null)
        return@OnActivityResult
      }
      val resolver = activity.contentResolver
      io.execute {
        try {
          if (json != null) {
            val stream = checkNotNull(resolver.openOutputStream(uri,"wt"))
            stream.bufferedWriter(Charsets.UTF_8).use { it.write(json) }
            promise.resolve(mapOf("name" to "", "content" to ""))
          } else {
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
              if (it.moveToFirst()) it.getString(0) else null
            } ?: uri.lastPathSegment.orEmpty()
            if (!name.endsWith(".json",true)) {
              promise.reject("E_EXTENSION","Выбери файл с расширением .json",null)
              return@execute
            }
            val text = checkNotNull(resolver.openInputStream(uri)).use {
              InputStreamReader(it, Charsets.UTF_8.newDecoder()).buffered().readText()
            }
            promise.resolve(mapOf("name" to name, "content" to text.removePrefix("\uFEFF")))
          }
        } catch (_: Exception) {
          if (json == null) promise.reject("E_READ","Не удалось прочитать файл. Проверь доступ и кодировку UTF-8.",null)
          else promise.reject("E_WRITE","Не удалось записать файл. Проверь доступ и свободное место.",null)
        } catch (_: OutOfMemoryError) {
          promise.reject("E_RAM","Недостаточно памяти для обработки файла",null)
        }
      }
    }
    OnDestroy {
      io.shutdown()
      pending = null
      output = null
    }
  }
}
