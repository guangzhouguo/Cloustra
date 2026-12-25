package com.cloustra.workspace

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class PhoneApplicationsTest {
    private val now = Instant.parse("2026-12-18T10:00:00Z").toEpochMilli()
    private val ticket = "乘车提醒 12月19日 09:20 上海虹桥站至杭州东站 G7535次列车"
    @Test fun summarizesWithoutExposingMessageBodies() {
        val result = NoticeStats.summarize(listOf("包裹待取件，取件码 123456","已签收","运单 Q000111 派送中","秘密"))
        assertEquals("4 条可见通知，待取件 1 条，已送达或取件 1 条，派送中 1 条", result)
        assertEquals("0 条可见通知", NoticeStats.summarize(emptyList()))
    }
    @Test fun matchesOneFutureTripAndMinimizesItsFields() {
        val rail = RailDeparture.select(listOf(ticket+"，座位 9F",ticket), now, true)
        assertEquals(RailDeparture("G7535","上海虹桥","杭州东",Instant.parse("2026-12-19T01:20:00Z").toEpochMilli()), rail)
        assertEquals(setOf("train","origin","destination","departure"),rail.json().keys().asSequence().toSet())
    }
    @Test fun rejectsExpiredCanceledIncompleteOrAmbiguousTrips() {
        for (bad in listOf(ticket+" 停运",ticket+" 改签",ticket+" 退票",ticket+" 10:12",ticket+" G1234",ticket.replace("19日","17日"),ticket.replace("12月19日",""),ticket.replace("09:20","24:70")))
            assertNull(RailDeparture.parse(bad,now))
        assertThrows(IllegalStateException::class.java) { RailDeparture.select(listOf(ticket,ticket.replace("G7535","G1234")),now,true) }
        assertThrows(IllegalStateException::class.java) { RailDeparture.select(listOf(ticket.replace("19日","20日")),now,true) }
    }
}
