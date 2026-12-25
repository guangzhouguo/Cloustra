package com.cloustra.sync

import android.content.Context
import android.content.ContentUris
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.DocumentsContract
import android.Manifest
import android.content.pm.PackageManager
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.text.Normalizer
import java.util.UUID

data class SourceItem(val key: String, val path: String, val stamp: String, val size: Long, val uri: Uri)
interface SyncSource {
    fun scan(): List<SourceItem>
    fun input(item: SourceItem): InputStream
    fun stable(item: SourceItem): Boolean
    fun install(remote: JSONObject, file: File, previous: SourceItem?): SourceItem
    fun recycle(item: SourceItem)
    fun relocate(item: SourceItem, path: String): SourceItem
}
fun ByteArray.sha256() = MessageDigest.getInstance("SHA-256").digest(this).joinToString("") { "%02x".format(it.toInt() and 255) }
fun materialize(context: Context, source: SyncSource, item: SourceItem, id: String,check:()->Unit={}): Pair<File, JSONObject> {
    UUID.fromString(id)
    val directory=File(context.noBackupFilesDir,"sync-staging").apply { mkdirs() };val file=File(directory,id)
    val whole=MessageDigest.getInstance("SHA-256");val blocks=JSONArray();var total=0L
    try {
        source.input(item).use { input -> FileOutputStream(file).use { output ->
            val block=ByteArray(BLOCK)
            while(true) { check();var read=0;while(read<BLOCK){val n=input.read(block,read,BLOCK-read);if(n<0)break;read+=n};if(read==0)break
                total+=read;require(total<=FILE_LIMIT){"文件超过 4 GiB 上限"};require(directory.usableSpace>8*1024*1024){"手机暂存空间不足"}
                val bytes=block.copyOf(read);whole.update(bytes);blocks.put(bytes.sha256());output.write(bytes)
            };output.fd.sync()
        } }
    } catch(error: Exception){file.delete();throw error}
    if(!source.stable(item)){file.delete();error("源文件在读取时变化，未上传混合内容")}
    val manifest=JSONObject().put("requestId",id).put("path",SyncApi.safePath(item.path)).put("size",total).put("sha256",whole.digest().joinToString(""){"%02x".format(it.toInt() and 255)}).put("blocks",blocks)
    return file to manifest
}

private val saverReservation = Regex("Cloustra-Restore-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.(?:jpg|jpeg|png)")

class PhotoSource(private val context: Context, private val photosOnly: Boolean = false, private val videosOnly: Boolean = false) : SyncSource {
    override fun scan(): List<SourceItem> = buildList {
        val allowed=if(Build.VERSION.SDK_INT>=33)(!videosOnly && context.checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES)==PackageManager.PERMISSION_GRANTED)||(!photosOnly && context.checkSelfPermission(Manifest.permission.READ_MEDIA_VIDEO)==PackageManager.PERMISSION_GRANTED)||(Build.VERSION.SDK_INT>=34&&context.checkSelfPermission(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)==PackageManager.PERMISSION_GRANTED)else context.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)==PackageManager.PERMISSION_GRANTED
        if(!allowed)throw SecurityException("相册授权已失效，请重新授权；主机备份保留")
        val collections = if (videosOnly) listOf(MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
            else if (photosOnly) listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI)
            else listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
        for(base in collections) {
            if(Build.VERSION.SDK_INT>=33){val permission=if(base==MediaStore.Images.Media.EXTERNAL_CONTENT_URI)Manifest.permission.READ_MEDIA_IMAGES else Manifest.permission.READ_MEDIA_VIDEO;val limited=Build.VERSION.SDK_INT>=34&&context.checkSelfPermission(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)==PackageManager.PERMISSION_GRANTED;if(context.checkSelfPermission(permission)!=PackageManager.PERMISSION_GRANTED&&!limited)continue}
            val columns=mutableListOf(MediaStore.MediaColumns._ID,MediaStore.MediaColumns.DISPLAY_NAME,MediaStore.MediaColumns.SIZE,MediaStore.MediaColumns.DATE_MODIFIED)
            if(Build.VERSION.SDK_INT>=30)columns.add(MediaStore.MediaColumns.GENERATION_MODIFIED)
            context.contentResolver.query(base,columns.toTypedArray(),null,null,MediaStore.MediaColumns.DATE_MODIFIED+" ASC")?.use { cursor ->
                while(cursor.moveToNext()) {
                    val id=cursor.getLong(0);val original=Normalizer.normalize(cursor.getString(1)?:"asset.bin",Normalizer.Form.NFC)
                    if (photosOnly && saverReservation.matches(original)) continue
                    val safe=original.replace(Regex("[\\\\/:<>\"|?*\\x00-\\x1f]"),"_").trim().trim('.').takeLast(140).ifEmpty{"asset.bin"}
                    val uri=ContentUris.withAppendedId(base,id);val prefix=if(base==MediaStore.Images.Media.EXTERNAL_CONTENT_URI)"照片" else "视频"
                    val stamp="${cursor.getLong(2)}:${cursor.getLong(3)}:${if(Build.VERSION.SDK_INT>=30)cursor.getLong(4)else 0}"
                    add(SourceItem(uri.toString(),"$prefix/$id-$safe",stamp,cursor.getLong(2),uri))
                }
            } ?: error("相册列表读取未完成，主机备份保留")
        }
    }
    override fun input(item: SourceItem)=context.contentResolver.openInputStream(item.uri)?:error("照片授权或内容已不可用")
    override fun stable(item: SourceItem): Boolean {
        val columns=mutableListOf(MediaStore.MediaColumns.SIZE,MediaStore.MediaColumns.DATE_MODIFIED);if(Build.VERSION.SDK_INT>=30)columns.add(MediaStore.MediaColumns.GENERATION_MODIFIED)
        return context.contentResolver.query(item.uri,columns.toTypedArray(),null,null,null)?.use{cursor->cursor.moveToFirst()&&"${cursor.getLong(0)}:${cursor.getLong(1)}:${if(Build.VERSION.SDK_INT>=30)cursor.getLong(2)else 0}"==item.stamp}?:false
    }
    override fun install(remote: JSONObject,file: File,previous: SourceItem?): SourceItem=error("相册使用单向备份")
    override fun recycle(item: SourceItem)=error("备份不会删除系统照片")
    override fun relocate(item: SourceItem,path: String)=item
}

class FolderSource(
    private val context: Context, uri: String,
    private val include: ((path: String, directory: Boolean) -> Boolean)? = null,
    private val chatTree: Uri? = null,
    private val skipFile: (SourceItem) -> Boolean = { false }
) : SyncSource {
    private val root=DocumentFile.fromTreeUri(context,Uri.parse(uri))?:error("文件夹授权不可用")
    private fun item(file: DocumentFile,path: String)=SourceItem(file.uri.toString(),SyncApi.safePath(path),"${file.length()}:${file.lastModified()}",file.length(),file.uri)
    override fun scan(): List<SourceItem> = buildList {
        require(root.exists()&&root.isDirectory){"来源目录离线，未传播删除"}
        fun walk(directory: DocumentFile,path: String,depth: Int){
            require(depth<=32);val children=directory.listFiles();val listing=DocumentsContract.buildChildDocumentsUriUsingTree(root.uri,DocumentsContract.getDocumentId(directory.uri));val count=context.contentResolver.query(listing,arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID),null,null,null)?.use{it.count}?:error("目录读取未完成，未传播删除");require(count==children.size){"目录正在变化，未传播删除"}
            for (file in children) {
                val name = file.name ?: error("无法读取文件名")
                if (name.startsWith('.') || name == "node_modules") continue
                val next = if (path.isEmpty()) name else "$path/$name"
                val isDirectory = file.isDirectory
                if (include?.invoke(next, isDirectory) == false) continue
                SyncApi.safePath(next)
                if (isDirectory) walk(file, next, depth + 1) else if (file.isFile) {
                    require(file.canRead()) { "来源文件不可读，未传播删除" }
                    val source = item(file, next)
                    if (skipFile(source)) continue
                    add(source)
                    require(size <= 10000) { "文件夹超过 10000 项上限" }
                }
            }
        };walk(root,"",0)
    }
    override fun input(item: SourceItem): InputStream {
        fun open() = context.contentResolver.openInputStream(item.uri) ?: error("文件不可读")
        val file = chatTree?.let { ChatPreviewFiles.localFile(context, it, item.path) }
        return if (file == null) open() else ChatPreviewFiles.localRead(file, ::open)
    }
    override fun stable(item: SourceItem): Boolean {val document=DocumentFile.fromSingleUri(context,item.uri)?:return false;return document.exists()&&"${document.length()}:${document.lastModified()}"==item.stamp}
    private fun location(path: String): Pair<DocumentFile,String> {
        val parts=SyncApi.safePath(path).split('/');var directory=root
        for(part in parts.dropLast(1)){val existing=directory.findFile(part);directory=existing?.also{require(it.isDirectory)}?:directory.createDirectory(part)?:error("不能创建同步目录")}
        return directory to parts.last()
    }
    override fun install(remote: JSONObject,file: File,previous: SourceItem?): SourceItem {
        val path=remote.getString("path");val (parent,name)=location(path);val existing=parent.findFile(name)
        if(existing!=null){require(previous!=null&&existing.uri==previous.uri&&item(existing,path).stamp==previous.stamp){"目标出现本地修改，已停止覆盖"}}
        val temporary=parent.createFile("application/octet-stream",".cloustra-temp-${UUID.randomUUID()}")?:error("文件提供方不可写")
        try {
            context.contentResolver.openOutputStream(temporary.uri,"wt")?.use { output->file.inputStream().use{it.copyTo(output)} }?:error("不能写入同步文件")
            if(existing!=null)require(existing.renameTo(".cloustra-recycle-${UUID.randomUUID()}-$name")){"文件提供方不支持可恢复替换"}
            require(temporary.renameTo(name)){"文件提供方不支持安全改名，原文件已保留"}
            val installed=parent.findFile(name)?:error("未确认文件保存")
            if(previous!=null&&previous.path!=path)recycle(previous)
            return item(installed,path)
        } catch(error: Exception){temporary.delete();throw error}
    }
    override fun recycle(item: SourceItem){val file=DocumentFile.fromSingleUri(context,item.uri)?:error("文件已不可用");if(file.exists())require(file.renameTo(".cloustra-recycle-${UUID.randomUUID()}-${file.name}")){"文件提供方不支持可恢复删除，已保留原件"}}
    override fun relocate(item: SourceItem,path: String): SourceItem {
        if(path==item.path)return item
        require(path.substringBeforeLast('/',"")==item.path.substringBeforeLast('/',"")){"冲突副本目录发生变化，请在文件中心处理"}
        val file=DocumentFile.fromSingleUri(context,item.uri)?:error("文件不可用");require(file.renameTo(SyncApi.safePath(path).substringAfterLast('/'))){"无法保留本地冲突副本"}
        return scan().firstOrNull{it.path==path}?:error("未确认本地冲突副本")
    }
}
