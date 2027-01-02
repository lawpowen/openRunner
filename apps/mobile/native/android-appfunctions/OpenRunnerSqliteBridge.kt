package dev.openrunner.app.appfunctions

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Direct SQLite WAL bridge for `openrunner.db`.
 *
 * Allows Android 16+ Gemini AppFunctions to read athlete metrics/plans and enqueue or apply
 * plan adjustments in the background without booting the React Native JavaScript runtime.
 */
class OpenRunnerSqliteBridge(private val context: Context) {

    companion object {
        private const val DB_FILENAME = "openrunner.db"
        private const val DEFAULT_VDOT = 49.5
        private const val MARATHON_METERS = 42195.0
        private const val THRESHOLD_VDOT_FRACTION = 0.88
        private const val METERS_PER_MILE = 1609.344

        // Jack Daniels & Jimmy Gilbert (1979) constants (mirroring @openrunner/core/pace/vdot.ts)
        private const val VO2_C0 = -4.6
        private const val VO2_C1 = 0.182258
        private const val VO2_C2 = 0.000104
        private const val PCT_BASE = 0.8
        private const val PCT_A1 = 0.1894393
        private const val PCT_K1 = -0.012778
        private const val PCT_A2 = 0.2989558
        private const val PCT_K2 = -0.1932605

        private val ISO_DATE_REGEX = Regex("^\\d{4}-\\d{2}-\\d{2}$")
        private val ALLOWED_PATCH_OPS = setOf(
            "swap_variant",
            "reschedule",
            "set_status",
            "scale_week_volume",
            "replace_workout",
        )
        private val DIRECT_SQL_PATCH_OPS = setOf(
            "swap_variant",
            "reschedule",
            "set_status",
        )
    }

    private data class ProfileSnapshot(
        val id: String,
        val displayName: String,
        val unitSystem: String,
        val locale: String,
        val fitnessVdot: Double,
        val thresholdPaceSecPerKm: Int,
        val maxHr: Int?,
        val restingHr: Int?,
        val allowDirectWrite: Boolean,
    )

    private data class PaceZoneMap(
        val vdot: Double,
        val thresholdPaceSecPerKm: Int,
        val recovery: Pair<Int, Int>,
        val easy: Pair<Int, Int>,
        val marathon: Pair<Int, Int>,
        val threshold: Pair<Int, Int>,
        val interval: Pair<Int, Int>,
        val repetition: Pair<Int, Int>,
    )

    private data class ActivePlanInfo(
        val id: String,
        val title: String,
        val pacePolicy: String,
        val lockedVdot: Double?,
    )

    /**
     * Resolves `expo-sqlite`'s exact Android database location first (`files/SQLite/openrunner.db`),
     * falling back to Android's standard `databases/openrunner.db`.
     */
    fun resolveDatabaseFile(): File? {
        val expoSqliteFile = File(context.filesDir, "SQLite/$DB_FILENAME")
        if (expoSqliteFile.exists() && expoSqliteFile.isFile) {
            return expoSqliteFile
        }
        val standardDbFile = context.getDatabasePath(DB_FILENAME)
        if (standardDbFile != null && standardDbFile.exists() && standardDbFile.isFile) {
            return standardDbFile
        }
        return null
    }

    private fun openReadOnly(): SQLiteDatabase? {
        val dbFile = resolveDatabaseFile() ?: return null
        val db = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READONLY,
        )
        db.rawQuery("PRAGMA busy_timeout = 5000;", null).use { }
        return db
    }

    private fun openReadWrite(): SQLiteDatabase? {
        val dbFile = resolveDatabaseFile() ?: return null
        val db = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READWRITE,
        )
        db.rawQuery("PRAGMA busy_timeout = 5000;", null).use { }
        db.rawQuery("PRAGMA journal_mode = WAL;", null).use { }
        db.execSQL("PRAGMA foreign_keys = ON;")
        return db
    }

    // ========================================================================
    // 1. getAthleteProfileAndPRs
    // ========================================================================

    fun getAthleteProfileAndPRs(): AthleteContextResponse {
        val db = openReadOnly()
            ?: return emptyAthleteResponse(
                "openRunner database has not been initialized yet. Open the openRunner app once to initialize your local profile.",
            )

        return db.use { database ->
            val profile = readProfile(database)
            val zones = computePaceZones(profile.fitnessVdot, profile.thresholdPaceSecPerKm)
            val isImperial = profile.unitSystem == "imperial"

            val easyRange = formatPaceRange(zones.easy, isImperial)
            val marathonRange = formatPaceRange(zones.marathon, isImperial)
            val thresholdRange = formatPaceRange(zones.threshold, isImperial)
            val intervalRange = formatPaceRange(zones.interval, isImperial)
            val repetitionRange = formatPaceRange(zones.repetition, isImperial)
            val thresholdSingle = formatSinglePace(zones.thresholdPaceSecPerKm, isImperial)

            val prsList = mutableListOf<String>()
            val prsJson = JSONArray()
            database.rawQuery(
                """
                SELECT distance_category, distance_meters, duration_sec, avg_pace_sec_per_km,
                       estimated_vdot, achieved_at, race_name, source
                FROM personal_records
                WHERE is_all_time_best = 1
                ORDER BY distance_meters ASC
                """.trimIndent(),
                null,
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val cat = cursor.getString(0) ?: continue
                    val durationSec = cursor.getInt(2)
                    val avgPace = cursor.getInt(3)
                    val vdot = cursor.getDouble(4)
                    val achievedAt = cursor.getString(5)?.take(10) ?: ""
                    val raceName = cursor.getString(6)
                    val formattedTime = formatDurationSec(durationSec)
                    val formattedPace = formatSinglePace(avgPace, isImperial)
                    val label = buildString {
                        append("$cat: $formattedTime ($formattedPace, VDOT ${format1(vdot)}")
                        if (!raceName.isNullOrBlank()) {
                            append(", $raceName")
                        }
                        if (achievedAt.isNotBlank()) {
                            append(", $achievedAt")
                        }
                        append(")")
                    }
                    prsList.add(label)
                    prsJson.put(
                        JSONObject()
                            .put("category", cat)
                            .put("durationSec", durationSec)
                            .put("formattedTime", formattedTime)
                            .put("avgPace", formattedPace)
                            .put("vdot", round1(vdot))
                            .put("achievedAt", achievedAt)
                            .put("raceName", raceName ?: JSONObject.NULL),
                    )
                }
            }

            // Fallback if is_all_time_best flags are missing
            if (prsList.isEmpty()) {
                database.rawQuery(
                    """
                    SELECT distance_category, MIN(duration_sec) AS best_dur, avg_pace_sec_per_km, estimated_vdot
                    FROM personal_records
                    GROUP BY distance_category
                    ORDER BY distance_meters ASC
                    """.trimIndent(),
                    null,
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        val cat = cursor.getString(0) ?: continue
                        val durationSec = cursor.getInt(1)
                        val avgPace = cursor.getInt(2)
                        val vdot = cursor.getDouble(3)
                        prsList.add(
                            "$cat: ${formatDurationSec(durationSec)} (${formatSinglePace(avgPace, isImperial)}, VDOT ${format1(vdot)})",
                        )
                    }
                }
            }

            var latestFitnessDate = ""
            var latestCtl = 0.0
            var latestAtl = 0.0
            var latestTsb = 0.0
            database.rawQuery(
                """
                SELECT date, ctl, atl, tsb
                FROM daily_fitness_metrics
                ORDER BY date DESC
                LIMIT 1
                """.trimIndent(),
                null,
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    latestFitnessDate = cursor.getString(0) ?: ""
                    latestCtl = round1(cursor.getDouble(1))
                    latestAtl = round1(cursor.getDouble(2))
                    latestTsb = round1(cursor.getDouble(3))
                }
            }

            val activeShoes = mutableListOf<String>()
            val shoesJson = JSONArray()
            database.rawQuery(
                """
                SELECT name, brand, initial_distance_meters, logged_distance_meters, max_distance_meters
                FROM shoes
                WHERE is_retired = 0
                ORDER BY created_at DESC
                """.trimIndent(),
                null,
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val name = cursor.getString(0) ?: continue
                    val brand = cursor.getString(1)
                    val totalMeters = cursor.getDouble(2) + cursor.getDouble(3)
                    val maxMeters = cursor.getDouble(4)
                    val totalKm = round1(totalMeters / 1000.0)
                    val maxKm = round1(maxMeters / 1000.0)
                    val fullName = if (!brand.isNullOrBlank() && !name.contains(brand, ignoreCase = true)) {
                        "$brand $name"
                    } else {
                        name
                    }
                    activeShoes.add("$fullName (${format1(totalKm)} / ${format1(maxKm)} km)")
                    shoesJson.put(
                        JSONObject()
                            .put("name", fullName)
                            .put("usedKm", totalKm)
                            .put("maxKm", maxKm),
                    )
                }
            }

            val contextPayload = JSONObject()
                .put("displayName", profile.displayName)
                .put("unitSystem", profile.unitSystem)
                .put("fitnessVdot", round1(profile.fitnessVdot))
                .put("thresholdPaceSecPerKm", zones.thresholdPaceSecPerKm)
                .put("thresholdPaceFormatted", thresholdSingle)
                .put(
                    "paceZones",
                    JSONObject()
                        .put("E", easyRange)
                        .put("M", marathonRange)
                        .put("T", thresholdRange)
                        .put("I", intervalRange)
                        .put("R", repetitionRange),
                )
                .put("personalRecords", prsJson)
                .put(
                    "fitnessForm",
                    JSONObject()
                        .put("date", latestFitnessDate)
                        .put("ctl", latestCtl)
                        .put("atl", latestAtl)
                        .put("tsb", latestTsb),
                )
                .put("activeShoes", shoesJson)
                .put("allowOsAiDirectWrite", profile.allowDirectWrite)

            AthleteContextResponse(
                displayName = profile.displayName,
                unitSystem = profile.unitSystem,
                fitnessVdot = round1(profile.fitnessVdot),
                thresholdPaceSecPerKm = zones.thresholdPaceSecPerKm,
                thresholdPaceFormatted = thresholdSingle,
                easyPaceRange = easyRange,
                marathonPaceRange = marathonRange,
                thresholdPaceRange = thresholdRange,
                intervalPaceRange = intervalRange,
                repetitionPaceRange = repetitionRange,
                personalRecords = prsList,
                latestCtl = latestCtl,
                latestAtl = latestAtl,
                latestTsb = latestTsb,
                activeShoes = activeShoes,
                allowDirectWrite = profile.allowDirectWrite,
                contextJson = contextPayload.toString(),
            )
        }
    }

    // ========================================================================
    // 2. getTodayWorkout
    // ========================================================================

    fun getTodayWorkout(): TodayWorkoutResponse {
        val todayIso = formatLocalDate(Date())
        val db = openReadOnly()
            ?: return TodayWorkoutResponse(
                hasWorkout = false,
                date = todayIso,
                planId = "",
                planTitle = "",
                workoutId = "",
                title = "No local database yet",
                workoutType = "rest",
                activeVariant = "A",
                status = "planned",
                estimatedDistanceKm = 0.0,
                estimatedDurationMin = 0,
                targetSummary = "Open openRunner once to initialize your local training plan.",
                hasPlanB = false,
                planBTitle = "",
            )

        return db.use { database ->
            val profile = readProfile(database)
            val activePlan = findActivePlan(database)
                ?: return@use TodayWorkoutResponse(
                    hasWorkout = false,
                    date = todayIso,
                    planId = "",
                    planTitle = "",
                    workoutId = "",
                    title = "No active training plan",
                    workoutType = "rest",
                    activeVariant = "A",
                    status = "planned",
                    estimatedDistanceKm = 0.0,
                    estimatedDurationMin = 0,
                    targetSummary = "No active training plan found in openRunner.",
                    hasPlanB = false,
                    planBTitle = "",
                )

            val effectiveVdot = if (activePlan.pacePolicy == "locked" && activePlan.lockedVdot != null && activePlan.lockedVdot > 0) {
                activePlan.lockedVdot
            } else {
                profile.fitnessVdot
            }
            val zones = computePaceZones(effectiveVdot, if (activePlan.pacePolicy == "locked") null else profile.thresholdPaceSecPerKm)
            val isImperial = profile.unitSystem == "imperial"

            database.rawQuery(
                """
                SELECT id, scheduled_date, active_variant, title, workout_type,
                       estimated_distance_meters, estimated_duration_sec, variant_a_json,
                       variant_b_json, status
                FROM planned_workouts
                WHERE plan_id = ? AND scheduled_date = ?
                ORDER BY day_of_week ASC
                LIMIT 1
                """.trimIndent(),
                arrayOf(activePlan.id, todayIso),
            ).use { cursor ->
                if (!cursor.moveToFirst()) {
                    val nextHint = findNextUpcomingWorkoutHint(database, activePlan.id, todayIso)
                    return@use TodayWorkoutResponse(
                        hasWorkout = false,
                        date = todayIso,
                        planId = activePlan.id,
                        planTitle = activePlan.title,
                        workoutId = "",
                        title = "Rest Day / No Scheduled Run",
                        workoutType = "rest",
                        activeVariant = "A",
                        status = "planned",
                        estimatedDistanceKm = 0.0,
                        estimatedDurationMin = 0,
                        targetSummary = nextHint,
                        hasPlanB = false,
                        planBTitle = "",
                    )
                }

                val workoutId = cursor.getString(0) ?: ""
                val scheduledDate = cursor.getString(1) ?: todayIso
                val activeVariant = if (cursor.getString(2) == "B") "B" else "A"
                val rowTitle = cursor.getString(3) ?: "Scheduled Workout"
                val workoutType = cursor.getString(4) ?: "easy"
                val rowDistM = if (cursor.isNull(5)) null else cursor.getDouble(5)
                val rowDurSec = if (cursor.isNull(6)) null else cursor.getInt(6)
                val variantAJson = cursor.getString(7) ?: ""
                val variantBJson = cursor.getString(8)
                val status = cursor.getString(9) ?: "planned"

                val hasPlanB = !variantBJson.isNullOrBlank()
                val variantAObj = safeParseJsonObject(variantAJson)
                val variantBObj = if (hasPlanB) safeParseJsonObject(variantBJson!!) else null
                val activeObj = if (activeVariant == "B" && variantBObj != null) variantBObj else variantAObj

                val resolvedTitle = activeObj?.optString("title")?.takeIf { it.isNotBlank() } ?: rowTitle
                val distMeters = activeObj?.let { if (it.has("estimatedDistanceMeters") && !it.isNull("estimatedDistanceMeters")) it.optDouble("estimatedDistanceMeters") else null }
                    ?: rowDistM
                    ?: 0.0
                val durSec = activeObj?.let { if (it.has("estimatedDurationSec") && !it.isNull("estimatedDurationSec")) it.optInt("estimatedDurationSec") else null }
                    ?: rowDurSec
                    ?: 0
                val planBTitle = variantBObj?.optString("title")?.takeIf { it.isNotBlank() } ?: ""
                val targetSummary = buildVariantTargetSummary(activeObj, zones, isImperial)

                TodayWorkoutResponse(
                    hasWorkout = workoutType != "rest",
                    date = scheduledDate,
                    planId = activePlan.id,
                    planTitle = activePlan.title,
                    workoutId = workoutId,
                    title = resolvedTitle,
                    workoutType = workoutType,
                    activeVariant = activeVariant,
                    status = status,
                    estimatedDistanceKm = round2(distMeters / 1000.0),
                    estimatedDurationMin = (durSec / 60.0).roundToInt(),
                    targetSummary = targetSummary,
                    hasPlanB = hasPlanB,
                    planBTitle = planBTitle,
                )
            }
        }
    }

    // ========================================================================
    // 3. getWeekSchedule
    // ========================================================================

    fun getWeekSchedule(weekOffset: Int): WeekScheduleResponse {
        val clampedOffset = weekOffset.coerceIn(-52, 52)
        val (weekStartIso, weekEndIso) = computeMondaySundayRange(clampedOffset)

        val db = openReadOnly()
            ?: return WeekScheduleResponse(
                planId = "",
                planTitle = "",
                weekOffset = clampedOffset,
                weekStartDate = weekStartIso,
                weekEndDate = weekEndIso,
                targetDistanceKm = 0.0,
                completedCount = 0,
                totalCount = 0,
                summary = "openRunner database has not been initialized yet.",
                workouts = emptyList(),
            )

        return db.use { database ->
            val profile = readProfile(database)
            val activePlan = findActivePlan(database)
                ?: return@use WeekScheduleResponse(
                    planId = "",
                    planTitle = "",
                    weekOffset = clampedOffset,
                    weekStartDate = weekStartIso,
                    weekEndDate = weekEndIso,
                    targetDistanceKm = 0.0,
                    completedCount = 0,
                    totalCount = 0,
                    summary = "No active training plan found in openRunner.",
                    workouts = emptyList(),
                )

            val effectiveVdot = if (activePlan.pacePolicy == "locked" && activePlan.lockedVdot != null && activePlan.lockedVdot > 0) {
                activePlan.lockedVdot
            } else {
                profile.fitnessVdot
            }
            val zones = computePaceZones(effectiveVdot, if (activePlan.pacePolicy == "locked") null else profile.thresholdPaceSecPerKm)
            val isImperial = profile.unitSystem == "imperial"

            var targetDistanceKm = 0.0
            var weekNotes = ""
            database.rawQuery(
                """
                SELECT target_distance_meters, notes
                FROM plan_weeks
                WHERE plan_id = ? AND start_date >= ? AND start_date <= ?
                ORDER BY week_number ASC
                LIMIT 1
                """.trimIndent(),
                arrayOf(activePlan.id, weekStartIso, weekEndIso),
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    if (!cursor.isNull(0)) {
                        targetDistanceKm = round1(cursor.getDouble(0) / 1000.0)
                    }
                    weekNotes = cursor.getString(1) ?: ""
                }
            }

            val items = mutableListOf<ScheduledWorkoutItem>()
            var completedCount = 0
            var summedDistM = 0.0

            database.rawQuery(
                """
                SELECT id, scheduled_date, day_of_week, active_variant, title, workout_type,
                       estimated_distance_meters, variant_a_json, variant_b_json, status
                FROM planned_workouts
                WHERE plan_id = ? AND scheduled_date >= ? AND scheduled_date <= ?
                ORDER BY scheduled_date ASC, day_of_week ASC
                """.trimIndent(),
                arrayOf(activePlan.id, weekStartIso, weekEndIso),
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val workoutId = cursor.getString(0) ?: continue
                    val scheduledDate = cursor.getString(1) ?: ""
                    val dayOfWeek = cursor.getInt(2)
                    val activeVariant = if (cursor.getString(3) == "B") "B" else "A"
                    val rowTitle = cursor.getString(4) ?: "Workout"
                    val workoutType = cursor.getString(5) ?: "easy"
                    val rowDistM = if (cursor.isNull(6)) 0.0 else cursor.getDouble(6)
                    val variantAJson = cursor.getString(7) ?: ""
                    val variantBJson = cursor.getString(8)
                    val status = cursor.getString(9) ?: "planned"

                    val hasPlanB = !variantBJson.isNullOrBlank()
                    val variantAObj = safeParseJsonObject(variantAJson)
                    val variantBObj = if (hasPlanB) safeParseJsonObject(variantBJson!!) else null
                    val activeObj = if (activeVariant == "B" && variantBObj != null) variantBObj else variantAObj

                    val resolvedTitle = activeObj?.optString("title")?.takeIf { it.isNotBlank() } ?: rowTitle
                    val distM = activeObj?.let {
                        if (it.has("estimatedDistanceMeters") && !it.isNull("estimatedDistanceMeters")) {
                            it.optDouble("estimatedDistanceMeters")
                        } else {
                            null
                        }
                    } ?: rowDistM

                    if (status == "completed") {
                        completedCount += 1
                    }
                    summedDistM += distM

                    items.add(
                        ScheduledWorkoutItem(
                            date = scheduledDate,
                            dayOfWeek = dayOfWeek,
                            workoutId = workoutId,
                            title = resolvedTitle,
                            workoutType = workoutType,
                            activeVariant = activeVariant,
                            status = status,
                            estimatedDistanceKm = round2(distM / 1000.0),
                            hasPlanB = hasPlanB,
                            targetSummary = buildVariantTargetSummary(activeObj, zones, isImperial),
                        ),
                    )
                }
            }

            if (targetDistanceKm <= 0.0 && summedDistM > 0.0) {
                targetDistanceKm = round1(summedDistM / 1000.0)
            }

            val summaryText = buildString {
                append("${activePlan.title} ($weekStartIso to $weekEndIso): ${items.size} session(s), $completedCount completed, target ${format1(targetDistanceKm)} km.")
                if (weekNotes.isNotBlank()) {
                    append(" Notes: $weekNotes")
                }
            }

            WeekScheduleResponse(
                planId = activePlan.id,
                planTitle = activePlan.title,
                weekOffset = clampedOffset,
                weekStartDate = weekStartIso,
                weekEndDate = weekEndIso,
                targetDistanceKm = targetDistanceKm,
                completedCount = completedCount,
                totalCount = items.size,
                summary = summaryText,
                workouts = items,
            )
        }
    }

    // ========================================================================
    // 4. getRecentActivities
    // ========================================================================

    fun getRecentActivities(days: Int): RecentActivitiesResponse {
        val normalizedDays = if (days <= 0) 14 else days.coerceIn(1, 365)
        val cutoffCal = Calendar.getInstance()
        cutoffCal.add(Calendar.DAY_OF_YEAR, -(normalizedDays - 1))
        val cutoffDateIso = formatLocalDate(cutoffCal.time)

        val db = openReadOnly()
            ?: return RecentActivitiesResponse(
                days = normalizedDays,
                totalActivities = 0,
                totalDistanceKm = 0.0,
                summary = "openRunner database has not been initialized yet.",
                activities = emptyList(),
            )

        return db.use { database ->
            val profile = readProfile(database)
            val isImperial = profile.unitSystem == "imperial"
            val list = mutableListOf<RecentActivityItem>()
            var totalDistM = 0.0

            database.rawQuery(
                """
                SELECT started_at, title, distance_meters, moving_sec, elapsed_sec,
                       avg_pace_sec_per_km, avg_gap_sec_per_km, avg_hr, rpe,
                       computed_trimp, computed_rtss
                FROM activities
                WHERE substr(started_at, 1, 10) >= ?
                ORDER BY started_at DESC
                LIMIT 30
                """.trimIndent(),
                arrayOf(cutoffDateIso),
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val date = cursor.getString(0)?.take(10) ?: ""
                    val title = cursor.getString(1)?.takeIf { it.isNotBlank() } ?: "Run"
                    val distanceMeters = cursor.getDouble(2)
                    val movingSec = cursor.getInt(3)
                    val elapsedSec = cursor.getInt(4)
                    val avgPaceSec = cursor.getInt(5)
                    val avgGapSec = if (cursor.isNull(6)) null else cursor.getInt(6)
                    val avgHr = if (cursor.isNull(7)) null else cursor.getInt(7)
                    val rpe = if (cursor.isNull(8)) null else cursor.getInt(8)
                    val trimp = if (cursor.isNull(9)) null else cursor.getDouble(9)
                    val rtss = if (cursor.isNull(10)) null else cursor.getDouble(10)
                    val load = round1(trimp ?: rtss ?: 0.0)

                    totalDistM += distanceMeters
                    val effectiveSec = if (movingSec > 0) movingSec else elapsedSec

                    list.add(
                        RecentActivityItem(
                            date = date,
                            title = title,
                            distanceKm = round2(distanceMeters / 1000.0),
                            movingDurationMin = (effectiveSec / 60.0).roundToInt(),
                            avgPace = formatSinglePace(avgPaceSec, isImperial),
                            avgGap = if (avgGapSec != null && avgGapSec > 0) formatSinglePace(avgGapSec, isImperial) else "",
                            avgHr = avgHr,
                            rpe = rpe,
                            load = load,
                        ),
                    )
                }
            }

            val totalKm = round1(totalDistM / 1000.0)
            val summary = if (list.isEmpty()) {
                "No completed running activities recorded in the last $normalizedDays day(s)."
            } else {
                "Last $normalizedDays day(s): ${list.size} run(s) totaling ${format1(totalKm)} km."
            }

            RecentActivitiesResponse(
                days = normalizedDays,
                totalActivities = list.size,
                totalDistanceKm = totalKm,
                summary = summary,
                activities = list,
            )
        }
    }

    // ========================================================================
    // 5. importTrainingPlanJson
    // ========================================================================

    fun importTrainingPlanJson(planJson: String, autoActivate: Boolean): PlanActionResponse {
        val cleaned = extractJsonObjectString(planJson)
            ?: return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Invalid JSON: planJson must be a valid OpenRunnerPlanV1 JSON object.",
            )

        val root = try {
            JSONObject(cleaned)
        } catch (e: Exception) {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "JSON parse error: ${e.message ?: "malformed JSON"}.",
            )
        }

        val schemaVersion = root.optString("schemaVersion", "")
        if (schemaVersion != "1.0.0") {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Unsupported or missing schemaVersion \"$schemaVersion\". Expected \"1.0.0\".",
            )
        }

        val meta = root.optJSONObject("meta")
        val planTitle = meta?.optString("title", "")?.trim() ?: ""
        if (meta == null || planTitle.isEmpty()) {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Missing required field meta.title in OpenRunnerPlanV1 payload.",
            )
        }

        val weeks = root.optJSONArray("weeks")
        if (weeks == null || weeks.length() == 0) {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Missing or empty weeks array in OpenRunnerPlanV1 payload.",
            )
        }

        val db = openReadWrite()
            ?: return PlanActionResponse(
                ok = false,
                status = "error",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "openRunner database is not initialized yet. Open the app once before importing a plan.",
            )

        return db.use { database ->
            val profile = readProfile(database)
            val nowIso = formatUtcIso(Date())
            val proposalId = "proposal-appfn-plan-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(6)}"
            val summary = buildString {
                append("Gemini Plan: $planTitle (${weeks.length()} wk)")
                if (autoActivate) {
                    append(" · Activate")
                }
            }

            database.beginTransaction()
            try {
                database.execSQL(
                    """
                    INSERT INTO ai_proposals (
                        id, origin, proposal_type, target_plan_id, summary,
                        payload_json, status, created_at, resolved_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """.trimIndent(),
                    arrayOf<Any?>(
                        proposalId,
                        "android_appfunction",
                        "full_plan",
                        null,
                        summary,
                        root.toString(2),
                        "pending",
                        nowIso,
                        null,
                    ),
                )
                incrementNativeMutationGen(database)
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }

            val directHint = if (profile.allowDirectWrite) {
                "Full training plans are always staged in the Inbox so you can inspect the calendar before replacing your active plan."
            } else {
                "Direct apply is disabled in Settings, so this plan is staged safely in the Inbox for confirmation."
            }

            PlanActionResponse(
                ok = true,
                status = "pending",
                proposalId = proposalId,
                targetPlanId = "",
                appliedDirectly = false,
                message = "Queued \"$planTitle\" (${weeks.length()} weeks) in openRunner's AI Coach Inbox / Plan banner. $directHint",
            )
        }
    }

    // ========================================================================
    // 6. applyPlanAdjustment
    // ========================================================================

    fun applyPlanAdjustment(patchJson: String): PlanActionResponse {
        val cleaned = extractJsonObjectString(patchJson)
            ?: return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Invalid JSON: patchJson must be a valid OpenRunnerPatchV1 JSON object.",
            )

        val root = try {
            JSONObject(cleaned)
        } catch (e: Exception) {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "JSON parse error: ${e.message ?: "malformed JSON"}.",
            )
        }

        val rawSchemaVersion = root.optString("schemaVersion", "1.0.0").trim()
        if (rawSchemaVersion.isNotEmpty() && rawSchemaVersion != "1.0.0") {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "Unsupported schemaVersion \"$rawSchemaVersion\". Expected \"1.0.0\".",
            )
        }
        if (!root.has("schemaVersion") || root.optString("schemaVersion").isBlank()) {
            root.put("schemaVersion", "1.0.0")
        }

        val operations = root.optJSONArray("operations")
        if (operations == null || operations.length() == 0) {
            return PlanActionResponse(
                ok = false,
                status = "rejected",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "OpenRunnerPatchV1 requires a non-empty operations array.",
            )
        }

        val opTypes = mutableListOf<String>()
        for (i in 0 until operations.length()) {
            val opObj = operations.optJSONObject(i)
                ?: return PlanActionResponse(
                    ok = false,
                    status = "rejected",
                    proposalId = "",
                    targetPlanId = "",
                    appliedDirectly = false,
                    message = "Operation at index $i must be a JSON object.",
                )
            val opName = opObj.optString("op", "").trim()
            if (opName !in ALLOWED_PATCH_OPS) {
                return PlanActionResponse(
                    ok = false,
                    status = "rejected",
                    proposalId = "",
                    targetPlanId = "",
                    appliedDirectly = false,
                    message = "Unsupported patch operation \"$opName\" at index $i.",
                )
            }
            opTypes.add(opName)
        }

        val db = openReadWrite()
            ?: return PlanActionResponse(
                ok = false,
                status = "error",
                proposalId = "",
                targetPlanId = "",
                appliedDirectly = false,
                message = "openRunner database is not initialized yet. Open the app once before applying adjustments.",
            )

        return db.use { database ->
            val profile = readProfile(database)
            val requestedPlanId = root.optString("planId", "").trim()
            val resolvedPlan = resolveTargetPlan(database, requestedPlanId)
                ?: return@use PlanActionResponse(
                    ok = false,
                    status = "rejected",
                    proposalId = "",
                    targetPlanId = requestedPlanId,
                    appliedDirectly = false,
                    message = "No active or matching training plan found in openRunner.",
                )

            // Normalize planId and rationale so JS previewPlanPatch / Zod validation always succeeds
            root.put("planId", resolvedPlan.id)
            val rationale = root.optString("rationale", "").trim().ifEmpty {
                "Gemini adjustment (${operations.length()} operation(s)) for ${resolvedPlan.title}"
            }.take(500)
            root.put("rationale", rationale)

            val nowIso = formatUtcIso(Date())
            val proposalId = "proposal-appfn-patch-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(6)}"
            val summary = rationale.take(120)
            val normalizedPayload = root.toString(2)

            val canApplyAllDirectly = profile.allowDirectWrite && opTypes.all { it in DIRECT_SQL_PATCH_OPS }

            if (canApplyAllDirectly) {
                val appliedNotes = mutableListOf<String>()
                var directError: String? = null

                database.beginTransaction()
                try {
                    for (i in 0 until operations.length()) {
                        val opObj = operations.getJSONObject(i)
                        val result = applySingleSimpleOpSqlite(database, resolvedPlan.id, opObj, nowIso)
                        if (result.first) {
                            appliedNotes.add(result.second)
                        } else {
                            directError = result.second
                            break
                        }
                    }

                    if (directError == null) {
                        database.execSQL(
                            "UPDATE training_plans SET updated_at = ? WHERE id = ?",
                            arrayOf<Any?>(nowIso, resolvedPlan.id),
                        )
                        database.execSQL(
                            """
                            INSERT INTO ai_proposals (
                                id, origin, proposal_type, target_plan_id, summary,
                                payload_json, status, created_at, resolved_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """.trimIndent(),
                            arrayOf<Any?>(
                                proposalId,
                                "android_appfunction",
                                "plan_patch",
                                resolvedPlan.id,
                                summary,
                                normalizedPayload,
                                "applied",
                                nowIso,
                                nowIso,
                            ),
                        )
                        incrementNativeMutationGen(database)
                        database.setTransactionSuccessful()
                    }
                } finally {
                    database.endTransaction()
                }

                if (directError == null) {
                    return@use PlanActionResponse(
                        ok = true,
                        status = "applied",
                        proposalId = proposalId,
                        targetPlanId = resolvedPlan.id,
                        appliedDirectly = true,
                        message = "Applied ${appliedNotes.size} adjustment(s) directly to \"${resolvedPlan.title}\": ${appliedNotes.joinToString("; ")}.",
                    )
                }

                // If a direct write couldn't match a row (e.g. missing workoutId), stage safely or return error
                return@use PlanActionResponse(
                    ok = false,
                    status = "rejected",
                    proposalId = "",
                    targetPlanId = resolvedPlan.id,
                    appliedDirectly = false,
                    message = "Direct adjustment failed: $directError",
                )
            }

            // Safe proposal staging (either allow_os_ai_direct_write == 0, or patch includes complex ops)
            database.beginTransaction()
            try {
                database.execSQL(
                    """
                    INSERT INTO ai_proposals (
                        id, origin, proposal_type, target_plan_id, summary,
                        payload_json, status, created_at, resolved_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """.trimIndent(),
                    arrayOf<Any?>(
                        proposalId,
                        "android_appfunction",
                        "plan_patch",
                        resolvedPlan.id,
                        summary,
                        normalizedPayload,
                        "pending",
                        nowIso,
                        null,
                    ),
                )
                incrementNativeMutationGen(database)
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }

            val reasonNote = if (!profile.allowDirectWrite) {
                "Direct apply is off in Settings; open openRunner → AI Coach → Inbox to review the Diff and approve."
            } else {
                "Contains structural volume/workout changes staged in AI Coach → Inbox for Diff preview before applying."
            }

            PlanActionResponse(
                ok = true,
                status = "pending",
                proposalId = proposalId,
                targetPlanId = resolvedPlan.id,
                appliedDirectly = false,
                message = "Queued ${operations.length()} plan adjustment(s) for \"${resolvedPlan.title}\". $reasonNote",
            )
        }
    }

    private fun applySingleSimpleOpSqlite(
        db: SQLiteDatabase,
        planId: String,
        opObj: JSONObject,
        nowIso: String,
    ): Pair<Boolean, String> {
        val op = opObj.optString("op", "").trim()
        val workoutId = opObj.optString("workoutId", "").trim()
        if (workoutId.isEmpty()) {
            return false to "Missing workoutId for $op operation."
        }

        // Verify workout exists in target plan
        var variantAJson = ""
        var variantBJson: String? = null
        var currentStatus = "planned"
        var currentTitle = workoutId

        db.rawQuery(
            """
            SELECT title, variant_a_json, variant_b_json, status
            FROM planned_workouts
            WHERE plan_id = ? AND id = ?
            LIMIT 1
            """.trimIndent(),
            arrayOf(planId, workoutId),
        ).use { cursor ->
            if (!cursor.moveToFirst()) {
                return false to "Workout \"$workoutId\" not found in plan \"$planId\"."
            }
            currentTitle = cursor.getString(0) ?: workoutId
            variantAJson = cursor.getString(1) ?: ""
            variantBJson = cursor.getString(2)
            currentStatus = cursor.getString(3) ?: "planned"
        }

        return when (op) {
            "swap_variant" -> {
                val variant = opObj.optString("variant", "").trim().uppercase(Locale.US)
                if (variant != "A" && variant != "B") {
                    return false to "Invalid variant \"$variant\" for workout \"$workoutId\" (must be A or B)."
                }
                if (variant == "B" && variantBJson.isNullOrBlank()) {
                    return false to "Workout \"$workoutId\" does not define a Plan B alternative."
                }
                val chosenObj = safeParseJsonObject(if (variant == "B") variantBJson!! else variantAJson)
                val newTitle = chosenObj?.optString("title")?.takeIf { it.isNotBlank() } ?: currentTitle
                val newDist = chosenObj?.let {
                    if (it.has("estimatedDistanceMeters") && !it.isNull("estimatedDistanceMeters")) it.optDouble("estimatedDistanceMeters") else null
                }
                val newDur = chosenObj?.let {
                    if (it.has("estimatedDurationSec") && !it.isNull("estimatedDurationSec")) it.optInt("estimatedDurationSec") else null
                }

                db.execSQL(
                    """
                    UPDATE planned_workouts
                    SET active_variant = ?,
                        title = ?,
                        estimated_distance_meters = COALESCE(?, estimated_distance_meters),
                        estimated_duration_sec = COALESCE(?, estimated_duration_sec),
                        updated_at = ?
                    WHERE plan_id = ? AND id = ?
                    """.trimIndent(),
                    arrayOf<Any?>(variant, newTitle, newDist, newDur, nowIso, planId, workoutId),
                )
                true to "Swapped \"$workoutId\" to Plan $variant ($newTitle)"
            }

            "reschedule" -> {
                val newDate = opObj.optString("newDate", "").trim()
                if (!ISO_DATE_REGEX.matches(newDate)) {
                    return false to "Invalid newDate \"$newDate\" for workout \"$workoutId\" (expected YYYY-MM-DD)."
                }
                val isoDow = computeIsoDayOfWeek(newDate)
                val nextStatus = if (currentStatus == "completed") "completed" else "modified"
                db.execSQL(
                    """
                    UPDATE planned_workouts
                    SET scheduled_date = ?,
                        day_of_week = ?,
                        status = ?,
                        updated_at = ?
                    WHERE plan_id = ? AND id = ?
                    """.trimIndent(),
                    arrayOf<Any?>(newDate, isoDow, nextStatus, nowIso, planId, workoutId),
                )
                true to "Rescheduled \"$currentTitle\" to $newDate"
            }

            "set_status" -> {
                val nextStatus = opObj.optString("status", "").trim().lowercase(Locale.US)
                if (nextStatus != "planned" && nextStatus != "skipped") {
                    return false to "Invalid status \"$nextStatus\" for set_status (must be planned or skipped)."
                }
                db.execSQL(
                    """
                    UPDATE planned_workouts
                    SET status = ?, updated_at = ?
                    WHERE plan_id = ? AND id = ?
                    """.trimIndent(),
                    arrayOf<Any?>(nextStatus, nowIso, planId, workoutId),
                )
                true to "Marked \"$currentTitle\" as $nextStatus"
            }

            else -> false to "Unsupported direct SQL op \"$op\"."
        }
    }

    // ========================================================================
    // Internal SQLite Query Helpers
    // ========================================================================

    private fun incrementNativeMutationGen(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS sync_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            INSERT INTO sync_meta (key, value) VALUES ('native_mutation_gen', '1')
            ON CONFLICT(key) DO UPDATE SET
                value = CAST(COALESCE(CAST(sync_meta.value AS INTEGER), 0) + 1 AS TEXT)
            """.trimIndent(),
        )
    }

    private fun readProfile(db: SQLiteDatabase): ProfileSnapshot {
        db.rawQuery(
            """
            SELECT id, display_name, unit_system, locale, fitness_vdot,
                   threshold_pace_sec_per_km, max_hr, resting_hr, allow_os_ai_direct_write
            FROM athlete_profiles
            LIMIT 1
            """.trimIndent(),
            null,
        ).use { cursor ->
            if (!cursor.moveToFirst()) {
                val defaultThreshold = estimateThresholdPaceFromVdot(DEFAULT_VDOT)
                return ProfileSnapshot(
                    id = "athlete-default",
                    displayName = "Runner",
                    unitSystem = "metric",
                    locale = "en",
                    fitnessVdot = DEFAULT_VDOT,
                    thresholdPaceSecPerKm = defaultThreshold,
                    maxHr = null,
                    restingHr = null,
                    allowDirectWrite = false,
                )
            }
            val rawVdot = if (cursor.isNull(4)) DEFAULT_VDOT else cursor.getDouble(4).takeIf { it > 0 } ?: DEFAULT_VDOT
            val rawThreshold = if (cursor.isNull(5)) null else cursor.getInt(5).takeIf { it > 0 }
            val thresholdPace = rawThreshold ?: estimateThresholdPaceFromVdot(rawVdot)
            return ProfileSnapshot(
                id = cursor.getString(0) ?: "athlete-default",
                displayName = cursor.getString(1) ?: "Runner",
                unitSystem = if (cursor.getString(2) == "imperial") "imperial" else "metric",
                locale = cursor.getString(3) ?: "en",
                fitnessVdot = rawVdot,
                thresholdPaceSecPerKm = thresholdPace,
                maxHr = if (cursor.isNull(6)) null else cursor.getInt(6),
                restingHr = if (cursor.isNull(7)) null else cursor.getInt(7),
                allowDirectWrite = cursor.getInt(8) == 1,
            )
        }
    }

    private fun findActivePlan(db: SQLiteDatabase): ActivePlanInfo? {
        db.rawQuery(
            """
            SELECT id, title, pace_policy, locked_vdot
            FROM training_plans
            ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC
            LIMIT 1
            """.trimIndent(),
            null,
        ).use { cursor ->
            if (!cursor.moveToFirst()) return null
            return ActivePlanInfo(
                id = cursor.getString(0) ?: return null,
                title = cursor.getString(1) ?: "Training Plan",
                pacePolicy = cursor.getString(2) ?: "dynamic",
                lockedVdot = if (cursor.isNull(3)) null else cursor.getDouble(3),
            )
        }
    }

    private fun resolveTargetPlan(db: SQLiteDatabase, requestedPlanId: String): ActivePlanInfo? {
        if (requestedPlanId.isNotEmpty()) {
            db.rawQuery(
                """
                SELECT id, title, pace_policy, locked_vdot
                FROM training_plans
                WHERE id = ?
                LIMIT 1
                """.trimIndent(),
                arrayOf(requestedPlanId),
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    return ActivePlanInfo(
                        id = cursor.getString(0) ?: requestedPlanId,
                        title = cursor.getString(1) ?: "Training Plan",
                        pacePolicy = cursor.getString(2) ?: "dynamic",
                        lockedVdot = if (cursor.isNull(3)) null else cursor.getDouble(3),
                    )
                }
            }
        }
        return findActivePlan(db)
    }

    private fun findNextUpcomingWorkoutHint(
        db: SQLiteDatabase,
        planId: String,
        todayIso: String,
    ): String {
        db.rawQuery(
            """
            SELECT scheduled_date, title
            FROM planned_workouts
            WHERE plan_id = ? AND scheduled_date > ? AND workout_type != 'rest'
            ORDER BY scheduled_date ASC
            LIMIT 1
            """.trimIndent(),
            arrayOf(planId, todayIso),
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                val nextDate = cursor.getString(0) ?: ""
                val nextTitle = cursor.getString(1) ?: "Scheduled run"
                return "Rest day today. Next scheduled session: $nextTitle on $nextDate."
            }
        }
        return "No workout scheduled for $todayIso."
    }

    // ========================================================================
    // Jack Daniels VDOT Pace Math (exact parity with @openrunner/core)
    // ========================================================================

    private fun calculateOxygenCost(velocityMPerMin: Double): Double =
        VO2_C0 + VO2_C1 * velocityMPerMin + VO2_C2 * velocityMPerMin * velocityMPerMin

    private fun calculatePercentVo2Max(durationMin: Double): Double =
        PCT_BASE + PCT_A1 * exp(PCT_K1 * durationMin) + PCT_A2 * exp(PCT_K2 * durationMin)

    private fun calculateVdotFromRace(distanceMeters: Double, durationSec: Double): Double {
        val durationMin = durationSec / 60.0
        val velocity = distanceMeters / durationMin
        return calculateOxygenCost(velocity) / calculatePercentVo2Max(durationMin)
    }

    private fun velocityFromOxygenCost(vo2: Double): Double {
        val disc = max(0.0, VO2_C1 * VO2_C1 - 4.0 * VO2_C2 * (VO2_C0 - vo2))
        return (-VO2_C1 + sqrt(disc)) / (2.0 * VO2_C2)
    }

    private fun paceSecPerKmAtVdotFraction(vdot: Double, fraction: Double): Double {
        val velocity = velocityFromOxygenCost(vdot * fraction)
        return 60000.0 / velocity
    }

    private fun predictRaceTimeFromVdot(vdot: Double, distanceMeters: Double): Double {
        var lowSec = max(1.0, distanceMeters / 12.0)
        var highSec = max(lowSec * 2.0, distanceMeters / 0.5)
        var guard = 0
        while (calculateVdotFromRace(distanceMeters, lowSec) < vdot && lowSec > 0.1 && guard < 30) {
            lowSec /= 2.0
            guard++
        }
        guard = 0
        while (calculateVdotFromRace(distanceMeters, highSec) > vdot && guard < 30) {
            highSec *= 2.0
            guard++
        }
        for (i in 0 until 64) {
            val mid = (lowSec + highSec) / 2.0
            if (calculateVdotFromRace(distanceMeters, mid) > vdot) {
                lowSec = mid
            } else {
                highSec = mid
            }
            if (highSec - lowSec < 1e-4) break
        }
        return (lowSec + highSec) / 2.0
    }

    private fun estimateThresholdPaceFromVdot(vdot: Double): Int =
        paceSecPerKmAtVdotFraction(vdot, THRESHOLD_VDOT_FRACTION).roundToInt()

    private fun makePacePair(fast: Double, slow: Double): Pair<Int, Int> {
        val f = fast.roundToInt()
        val s = slow.roundToInt()
        return if (f <= s) f to s else s to f
    }

    private fun computePaceZones(vdot: Double, thresholdOverrideSecPerKm: Int?): PaceZoneMap {
        val safeVdot = vdot.coerceIn(20.0, 90.0)
        val rRange = makePacePair(
            paceSecPerKmAtVdotFraction(safeVdot, 1.09),
            paceSecPerKmAtVdotFraction(safeVdot, 1.05),
        )
        val iRange = makePacePair(
            paceSecPerKmAtVdotFraction(safeVdot, 1.0),
            paceSecPerKmAtVdotFraction(safeVdot, 0.965),
        )
        val tRange = makePacePair(
            paceSecPerKmAtVdotFraction(safeVdot, 0.895),
            paceSecPerKmAtVdotFraction(safeVdot, 0.865),
        )
        val eRange = makePacePair(
            paceSecPerKmAtVdotFraction(safeVdot, 0.74),
            paceSecPerKmAtVdotFraction(safeVdot, 0.65),
        )
        val recRange = makePacePair(
            paceSecPerKmAtVdotFraction(safeVdot, 0.64),
            paceSecPerKmAtVdotFraction(safeVdot, 0.58),
        )
        val marathonPace = predictRaceTimeFromVdot(safeVdot, MARATHON_METERS) / (MARATHON_METERS / 1000.0)
        val rawMFast = (marathonPace * 0.985).roundToInt()
        val rawMSlow = (marathonPace * 1.015).roundToInt()
        val mFast = max(rawMFast, tRange.second + 1)
        val mSlow = max(mFast, min(rawMSlow, eRange.first - 1))

        val thresholdSec = thresholdOverrideSecPerKm?.takeIf { it > 0 }
            ?: estimateThresholdPaceFromVdot(safeVdot)

        return PaceZoneMap(
            vdot = safeVdot,
            thresholdPaceSecPerKm = thresholdSec,
            recovery = recRange,
            easy = eRange,
            marathon = mFast to mSlow,
            threshold = tRange,
            interval = iRange,
            repetition = rRange,
        )
    }

    private fun buildVariantTargetSummary(
        variantObj: JSONObject?,
        zones: PaceZoneMap,
        isImperial: Boolean,
    ): String {
        if (variantObj == null) return ""
        val summary = variantObj.optString("summary", "").trim()
        val steps = variantObj.optJSONArray("steps")
        val parts = mutableListOf<String>()

        if (steps != null) {
            for (i in 0 until steps.length()) {
                val node = steps.optJSONObject(i) ?: continue
                val kind = node.optString("kind", "step")
                if (kind == "repeat") {
                    val repeats = node.optInt("repeats", 1)
                    val inner = node.optJSONArray("steps")
                    val innerParts = mutableListOf<String>()
                    if (inner != null) {
                        for (j in 0 until inner.length()) {
                            inner.optJSONObject(j)?.let { innerParts.add(describeStep(it, zones, isImperial)) }
                        }
                    }
                    if (innerParts.isNotEmpty()) {
                        parts.add("${repeats}x(${innerParts.joinToString(" / ")})")
                    }
                } else {
                    parts.add(describeStep(node, zones, isImperial))
                }
            }
        }

        val stepsStr = parts.filter { it.isNotBlank() }.joinToString(" -> ")
        return when {
            stepsStr.isNotBlank() && summary.isNotBlank() -> "$stepsStr ($summary)"
            stepsStr.isNotBlank() -> stepsStr
            summary.isNotBlank() -> summary
            else -> "Open-paced run"
        }
    }

    private fun describeStep(step: JSONObject, zones: PaceZoneMap, isImperial: Boolean): String {
        val label = step.optString("label", "").trim()
        val duration = step.optJSONObject("duration")
        val durText = when (duration?.optString("kind")) {
            "distance" -> {
                val meters = duration.optDouble("meters", 0.0)
                if (meters >= 1000.0) "${format1(meters / 1000.0)}km" else "${meters.roundToInt()}m"
            }
            "time" -> {
                val sec = duration.optInt("seconds", 0)
                if (sec >= 60 && sec % 60 == 0) "${sec / 60}min" else "${sec}s"
            }
            "lap_button" -> "Lap"
            else -> ""
        }

        val target = step.optJSONObject("target")
        val paceText = resolveStepPaceText(target, zones, isImperial)

        val head = if (label.isNotBlank()) label else durText
        return buildString {
            append(head)
            if (paceText.isNotBlank()) {
                append(" [$paceText]")
            }
        }
    }

    private fun resolveStepPaceText(
        target: JSONObject?,
        zones: PaceZoneMap,
        isImperial: Boolean,
    ): String {
        if (target == null) return ""
        val rangeArr = target.optJSONArray("paceRangeSecPerKm")
        if (rangeArr != null && rangeArr.length() == 2) {
            val fast = rangeArr.optInt(0, 0)
            val slow = rangeArr.optInt(1, 0)
            if (fast > 0 && slow > 0) {
                return formatPaceRange(fast to slow, isImperial)
            }
        }
        val zone = target.optString("paceZone", "").uppercase(Locale.US)
        val pair = when (zone) {
            "RECOVERY" -> zones.recovery
            "E" -> zones.easy
            "M" -> zones.marathon
            "T" -> zones.threshold
            "I" -> zones.interval
            "R" -> zones.repetition
            else -> null
        } ?: return ""
        return "$zone ${formatPaceRange(pair, isImperial)}"
    }

    // ========================================================================
    // Formatting & Date Utilities (API 24+ safe)
    // ========================================================================

    private fun emptyAthleteResponse(reason: String): AthleteContextResponse =
        AthleteContextResponse(
            displayName = "Runner",
            unitSystem = "metric",
            fitnessVdot = DEFAULT_VDOT,
            thresholdPaceSecPerKm = estimateThresholdPaceFromVdot(DEFAULT_VDOT),
            thresholdPaceFormatted = formatSinglePace(estimateThresholdPaceFromVdot(DEFAULT_VDOT), false),
            easyPaceRange = "",
            marathonPaceRange = "",
            thresholdPaceRange = "",
            intervalPaceRange = "",
            repetitionPaceRange = "",
            personalRecords = emptyList(),
            latestCtl = 0.0,
            latestAtl = 0.0,
            latestTsb = 0.0,
            activeShoes = emptyList(),
            allowDirectWrite = false,
            contextJson = JSONObject().put("error", reason).toString(),
        )

    private fun formatSinglePace(secPerKm: Int, isImperial: Boolean): String {
        val sec = if (isImperial) (secPerKm * (METERS_PER_MILE / 1000.0)).roundToInt() else secPerKm
        val unit = if (isImperial) "/mi" else "/km"
        val mins = sec / 60
        val rem = sec % 60
        return String.format(Locale.US, "%d:%02d %s", mins, rem, unit)
    }

    private fun formatPaceRange(rangeSecPerKm: Pair<Int, Int>, isImperial: Boolean): String {
        val factor = if (isImperial) METERS_PER_MILE / 1000.0 else 1.0
        val unit = if (isImperial) "/mi" else "/km"
        val fast = (rangeSecPerKm.first * factor).roundToInt()
        val slow = (rangeSecPerKm.second * factor).roundToInt()
        return String.format(
            Locale.US,
            "%d:%02d-%d:%02d %s",
            fast / 60,
            fast % 60,
            slow / 60,
            slow % 60,
            unit,
        )
    }

    private fun formatDurationSec(totalSec: Int): String {
        val safe = max(0, totalSec)
        val hours = safe / 3600
        val mins = (safe % 3600) / 60
        val secs = safe % 60
        return if (hours > 0) {
            String.format(Locale.US, "%d:%02d:%02d", hours, mins, secs)
        } else {
            String.format(Locale.US, "%d:%02d", mins, secs)
        }
    }

    private fun formatLocalDate(date: Date): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        sdf.timeZone = TimeZone.getDefault()
        return sdf.format(date)
    }

    private fun formatUtcIso(date: Date): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(date)
    }

    private fun computeMondaySundayRange(weekOffset: Int): Pair<String, String> {
        val cal = Calendar.getInstance()
        cal.set(Calendar.HOUR_OF_DAY, 12)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        val dow = cal.get(Calendar.DAY_OF_WEEK)
        val daysFromMonday = when (dow) {
            Calendar.SUNDAY -> 6
            else -> dow - Calendar.MONDAY
        }
        cal.add(Calendar.DAY_OF_YEAR, -daysFromMonday + weekOffset * 7)
        val mondayIso = formatLocalDate(cal.time)
        cal.add(Calendar.DAY_OF_YEAR, 6)
        val sundayIso = formatLocalDate(cal.time)
        return mondayIso to sundayIso
    }

    private fun computeIsoDayOfWeek(isoDate: String): Int {
        return try {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            sdf.timeZone = TimeZone.getTimeZone("UTC")
            val parsed = sdf.parse(isoDate) ?: return 1
            val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"))
            cal.time = parsed
            when (cal.get(Calendar.DAY_OF_WEEK)) {
                Calendar.SUNDAY -> 7
                else -> cal.get(Calendar.DAY_OF_WEEK) - 1
            }
        } catch (_: Exception) {
            1
        }
    }

    private fun safeParseJsonObject(raw: String): JSONObject? {
        if (raw.isBlank()) return null
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            null
        }
    }

    private fun extractJsonObjectString(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val stripped = trimmed
            .removePrefix("```json")
            .removePrefix("```JSON")
            .removePrefix("```")
            .removeSuffix("```")
            .trim()
        val firstBrace = stripped.indexOf('{')
        val lastBrace = stripped.lastIndexOf('}')
        if (firstBrace < 0 || lastBrace <= firstBrace) return null
        return stripped.substring(firstBrace, lastBrace + 1)
    }

    private fun round1(value: Double): Double = (value * 10.0).roundToInt() / 10.0
    private fun round2(value: Double): Double = (value * 100.0).roundToInt() / 100.0
    private fun format1(value: Double): String = String.format(Locale.US, "%.1f", value)
}
