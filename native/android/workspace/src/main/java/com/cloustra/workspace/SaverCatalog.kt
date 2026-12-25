package com.cloustra.workspace

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** Independent of the regular sync index: a rescan or a paused backup must not lose a restore handle. */
internal class SaverCatalog(context: Context) : SQLiteOpenHelper(context, "photo-saver.sqlite", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE photos(job TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(job,id))")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
    fun all(job: String) = readableDatabase.rawQuery("SELECT data FROM photos WHERE job=? ORDER BY rowid DESC", arrayOf(job)).use {
        buildList { while (it.moveToNext()) add(JSONObject(it.getString(0))) }
    }
    fun allRecords() = readableDatabase.rawQuery("SELECT data FROM photos",null).use { c ->
        buildList { while (c.moveToNext()) add(JSONObject(c.getString(0))) }
    }
    fun save(job: String, row: JSONObject) {
        writableDatabase.insertWithOnConflict("photos", null, ContentValues().apply {
            put("job", job); put("id", row.getString("key")); put("data", row.toString())
        }, SQLiteDatabase.CONFLICT_REPLACE).also { check(it != -1L) { mobileText("未能保存本机归档记录", "Failed to save local archive records") } }
    }
}
