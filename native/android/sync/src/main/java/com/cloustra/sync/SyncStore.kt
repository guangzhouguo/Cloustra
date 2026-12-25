package com.cloustra.sync

import android.content.Context
import android.content.ContentValues
import android.database.sqlite.SQLiteOpenHelper
import android.database.sqlite.SQLiteDatabase
import org.json.JSONObject
import java.io.Closeable

// On Android 8 and 9 SQLiteOpenHelper has close() but does not implement AutoCloseable.
class SyncStore(context: Context) : SQLiteOpenHelper(context, "file-sync.sqlite", null, 1), Closeable {
    companion object { private val controls=Any() }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL)")
        db.execSQL("CREATE TABLE entries(job TEXT NOT NULL,key TEXT NOT NULL,remote_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(job,key),UNIQUE(job,remote_id))")
        db.execSQL("CREATE TABLE pending(job TEXT PRIMARY KEY,data TEXT NOT NULL)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
    private val encryption = KeystoreText("cloustra-file-sync-v1")
    fun jobs(): List<JSONObject> = readableDatabase.rawQuery("SELECT data FROM jobs", null).use { cursor -> buildList { while (cursor.moveToNext()) add(JSONObject(encryption.unseal(cursor.getString(0)))) } }
    fun job(id: String): JSONObject? = readableDatabase.rawQuery("SELECT data FROM jobs WHERE id=?", arrayOf(id)).use { if (it.moveToFirst()) JSONObject(encryption.unseal(it.getString(0))) else null }
    private fun writeJob(job: JSONObject) { writableDatabase.insertWithOnConflict("jobs", null, ContentValues().apply { put("id", job.getString("id")); put("data", encryption.seal(job.toString())) }, SQLiteDatabase.CONFLICT_REPLACE) }
    fun saveJob(job: JSONObject) = synchronized(controls) { job.put("controlRevision",(this.job(job.getString("id"))?.optLong("controlRevision")?:0)+1);writeJob(job) }
    fun replaceControl(job: JSONObject): Boolean = synchronized(controls) {
        val current = this.job(job.getString("id")) ?: return@synchronized false
        if (current.optLong("controlRevision") != job.optLong("controlRevision")) return@synchronized false
        saveJob(job)
        true
    }
    fun updateJob(id: String, edit: (JSONObject) -> Unit): JSONObject? = synchronized(controls) {
        val current = job(id) ?: return@synchronized null
        edit(current)
        saveJob(current)
        current
    }
    fun saveProgress(job: JSONObject): Boolean = synchronized(controls) {
        val current=this.job(job.getString("id"))?:return@synchronized false
        if(current.optLong("controlRevision")!=job.optLong("controlRevision"))return@synchronized false
        writeJob(job);true
    }
    fun entries(job: String): Map<String, JSONObject> = readableDatabase.rawQuery("SELECT key,data FROM entries WHERE job=?", arrayOf(job)).use { cursor -> buildMap { while (cursor.moveToNext()) put(cursor.getString(0), JSONObject(cursor.getString(1))) } }
    fun photoEntryPage(job: String, after: String, limit: Int): List<Pair<String,String>> {
        require(limit in 1..1000)
        fun page(operator: String, max: Int) = readableDatabase.rawQuery(
            "SELECT key,data FROM entries WHERE job=? AND key $operator ? ORDER BY key LIMIT ?",
            arrayOf(job, after, max.toString())).use { c -> buildList {
                while(c.moveToNext()) add(c.getString(0) to JSONObject(c.getString(1)).optString("stamp"))
            } }
        val first = page(">",limit)
        return if (first.size == limit || after.isEmpty()) first else first + page("<=",limit-first.size)
    }
    fun entryCount(job: String): Long = android.database.DatabaseUtils.longForQuery(
        readableDatabase, "SELECT COUNT(*) FROM entries WHERE job=?", arrayOf(job))
    fun saveEntry(job: String, key: String, value: JSONObject) { writableDatabase.insertWithOnConflict("entries", null, ContentValues().apply { put("job", job); put("key", key);put("remote_id",value.getJSONObject("remote").getString("id")); put("data", value.toString()) }, SQLiteDatabase.CONFLICT_REPLACE) }
    fun removeEntry(job: String, key: String) { writableDatabase.delete("entries", "job=? AND key=?", arrayOf(job, key)) }
    fun reset(job: String, keep: JSONObject?=null) {writableDatabase.beginTransaction();try{writableDatabase.delete("entries", "job=?", arrayOf(job));pending(job,keep);writableDatabase.setTransactionSuccessful()}finally{writableDatabase.endTransaction()}}
    fun pending(job: String): JSONObject? = readableDatabase.rawQuery("SELECT data FROM pending WHERE job=?", arrayOf(job)).use { if (it.moveToFirst()) JSONObject(it.getString(0)) else null }
    fun pending(job: String, value: JSONObject?) {
        if (value == null) writableDatabase.delete("pending", "job=?", arrayOf(job))
        else writableDatabase.insertWithOnConflict("pending", null, ContentValues().apply { put("job", job); put("data", value.toString()) }, SQLiteDatabase.CONFLICT_REPLACE)
    }
}
