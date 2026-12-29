package dev.openrunner.app.appfunctions

import androidx.annotation.RequiresApi
import androidx.appfunctions.AppFunctionDeclaration
import androidx.appfunctions.AppFunctionSerializable
import androidx.appfunctions.AppFunctionService
import androidx.appfunctions.AppFunctionServiceEntryPoint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Athlete profile, Jack Daniels VDOT pace zones, PR wall, CTL/ATL/TSB form, and active shoes.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class AthleteContextResponse(
    /** The runner's display name. */
    val displayName: String,
    /** Preferred unit system ("metric" or "imperial"). */
    val unitSystem: String,
    /** Current active Jack Daniels VDOT fitness anchor. */
    val fitnessVdot: Double,
    /** Estimated or configured lactate threshold pace in seconds per kilometer. */
    val thresholdPaceSecPerKm: Int,
    /** Formatted lactate threshold pace string (e.g. "4:15 /km"). */
    val thresholdPaceFormatted: String,
    /** Expanded Easy (E) aerobic training pace range. */
    val easyPaceRange: String,
    /** Expanded Marathon (M) pace range. */
    val marathonPaceRange: String,
    /** Expanded Lactate Threshold (T) pace range. */
    val thresholdPaceRange: String,
    /** Expanded VO2max Interval (I) pace range. */
    val intervalPaceRange: String,
    /** Expanded Repetition (R) speed pace range. */
    val repetitionPaceRange: String,
    /** Formatted list of all-time 5K, 10K, HM, and FM personal records. */
    val personalRecords: List<String>,
    /** Latest Chronic Training Load (42-day fitness EMA). */
    val latestCtl: Double,
    /** Latest Acute Training Load (7-day fatigue EMA). */
    val latestAtl: Double,
    /** Latest Training Stress Balance (Form = CTL - ATL). */
    val latestTsb: Double,
    /** Active running shoes with cumulative mileage vs max retirement mileage. */
    val activeShoes: List<String>,
    /** Whether the user enabled direct writes without inbox confirmation in Settings. */
    val allowDirectWrite: Boolean,
    /** Complete compact JSON representation of the athlete context. */
    val contextJson: String,
)

/**
 * Today's scheduled workout from the active openRunner training plan.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class TodayWorkoutResponse(
    /** True when a running or training session is scheduled for today. */
    val hasWorkout: Boolean,
    /** Local calendar date in YYYY-MM-DD format. */
    val date: String,
    /** Active training plan ID. */
    val planId: String,
    /** Active training plan title. */
    val planTitle: String,
    /** Unique planned workout ID (used in OpenRunnerPatchV1 operations). */
    val workoutId: String,
    /** Active workout title (Plan A or Plan B depending on activeVariant). */
    val title: String,
    /** Workout type (easy, long, tempo, threshold, interval, repetition, strides, race, rest, etc.). */
    val workoutType: String,
    /** Active workout variant ("A" for primary or "B" for fatigue/weather alternative). */
    val activeVariant: String,
    /** Workout completion status ("planned", "completed", "skipped", or "modified"). */
    val status: String,
    /** Estimated workout distance in kilometers. */
    val estimatedDistanceKm: Double,
    /** Estimated workout duration in minutes. */
    val estimatedDurationMin: Int,
    /** Human-readable structured step breakdown with expanded target paces. */
    val targetSummary: String,
    /** True if this workout includes a Plan B alternative variant. */
    val hasPlanB: Boolean,
    /** Title of the Plan B alternative workout if available, otherwise empty. */
    val planBTitle: String,
)

/**
 * Single scheduled workout entry inside a weekly training schedule.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class ScheduledWorkoutItem(
    /** Scheduled local date in YYYY-MM-DD format. */
    val date: String,
    /** ISO day of week (1 = Monday through 7 = Sunday). */
    val dayOfWeek: Int,
    /** Unique planned workout ID for patch adjustments. */
    val workoutId: String,
    /** Active workout title. */
    val title: String,
    /** Workout category (easy, threshold, interval, long, rest, etc.). */
    val workoutType: String,
    /** Active variant ("A" or "B"). */
    val activeVariant: String,
    /** Current status ("planned", "completed", "skipped", or "modified"). */
    val status: String,
    /** Estimated workout distance in kilometers. */
    val estimatedDistanceKm: Double,
    /** True when a Plan B alternative exists for this session. */
    val hasPlanB: Boolean,
    /** Concise structured step and pace summary. */
    val targetSummary: String,
)

/**
 * 7-day Monday-to-Sunday schedule from the runner's active training plan.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class WeekScheduleResponse(
    /** Active training plan ID. */
    val planId: String,
    /** Active training plan title. */
    val planTitle: String,
    /** Requested week offset (0 = current week, 1 = next week, -1 = last week). */
    val weekOffset: Int,
    /** Monday start date of the week in YYYY-MM-DD format. */
    val weekStartDate: String,
    /** Sunday end date of the week in YYYY-MM-DD format. */
    val weekEndDate: String,
    /** Target weekly mileage in kilometers. */
    val targetDistanceKm: Double,
    /** Number of workouts marked completed in this week. */
    val completedCount: Int,
    /** Total scheduled entries in this week. */
    val totalCount: Int,
    /** Short summary of the week's plan and focus notes. */
    val summary: String,
    /** Ordered list of planned workouts in the requested 7-day window. */
    val workouts: List<ScheduledWorkoutItem>,
)

/**
 * Summary of a single completed running activity stored in openRunner.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class RecentActivityItem(
    /** Activity date in YYYY-MM-DD format. */
    val date: String,
    /** Activity title. */
    val title: String,
    /** Recorded running distance in kilometers. */
    val distanceKm: Double,
    /** Moving duration in minutes. */
    val movingDurationMin: Int,
    /** Formatted average pace string. */
    val avgPace: String,
    /** Formatted average Grade Adjusted Pace (GAP) if available, otherwise empty. */
    val avgGap: String,
    /** Average heart rate in beats per minute, if available. */
    val avgHr: Int?,
    /** Subjective rating of perceived exertion (1 to 10), if recorded. */
    val rpe: Int?,
    /** Computed training load score (TRIMP when heart rate exists, else rTSS). */
    val load: Double,
)

/**
 * List of recent completed running activities over the requested lookback window.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class RecentActivitiesResponse(
    /** Lookback window in days. */
    val days: Int,
    /** Total number of activities returned. */
    val totalActivities: Int,
    /** Total distance covered across returned activities in kilometers. */
    val totalDistanceKm: Double,
    /** Human-readable summary of recent training volume. */
    val summary: String,
    /** Completed running activities ordered newest first. */
    val activities: List<RecentActivityItem>,
)

/**
 * Result of staging or directly applying an OpenRunnerPlanV1 or OpenRunnerPatchV1 mutation.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class PlanActionResponse(
    /** True when the proposal or direct adjustment succeeded. */
    val ok: Boolean,
    /** Resulting proposal status ("pending", "applied", "rejected", or "error"). */
    val status: String,
    /** Created ai_proposals row ID, if persisted. */
    val proposalId: String,
    /** Target training plan ID, if applicable. */
    val targetPlanId: String,
    /** True if mutations were written directly to planned_workouts in SQLite. */
    val appliedDirectly: Boolean,
    /** Clear confirmation or validation error message to relay to the runner. */
    val message: String,
)

/**
 * Android 16+ (API 36) Jetpack AppFunctions entry point for openRunner.
 *
 * KSP (`androidx.appfunctions:appfunctions-compiler:1.0.0`) generates the concrete
 * `OpenRunnerAppFunctionService` subclass and `openrunner_app_function_service.xml` asset.
 */
@RequiresApi(36)
@AppFunctionServiceEntryPoint(
    serviceName = "OpenRunnerAppFunctionService",
    appFunctionXmlFileName = "openrunner_app_function_service",
)
abstract class BaseOpenRunnerAppFunctionService : AppFunctionService() {

    private val sqliteBridge: OpenRunnerSqliteBridge by lazy {
        OpenRunnerSqliteBridge(applicationContext)
    }

    /**
     * Reads the runner's profile, active Jack Daniels VDOT fitness anchor, expanded E/M/T/I/R
     * training pace zones, 5K/10K/HM/FM personal records, latest CTL/ATL/TSB fitness-fatigue
     * form metrics, and active running shoes directly from local SQLite.
     *
     * @return Structured athlete context and expanded training pace zones.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getAthleteProfileAndPRs(): AthleteContextResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.getAthleteProfileAndPRs()
        }

    /**
     * Returns today's scheduled workout from the runner's active training plan, including the
     * active variant (Plan A or Plan B), distance, expanded target pace summary, and whether a
     * Plan B alternative exists.
     *
     * @return Today's scheduled workout details or rest-day summary.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getTodayWorkout(): TodayWorkoutResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.getTodayWorkout()
        }

    /**
     * Returns the 7-day Monday-to-Sunday workout schedule from the active training plan.
     *
     * @param weekOffset Relative week offset from the current week (0 = this week, 1 = next week, -1 = last week).
     * @return Weekly target mileage, completion count, and all planned workouts in that 7-day window.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getWeekSchedule(weekOffset: Int): WeekScheduleResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.getWeekSchedule(weekOffset)
        }

    /**
     * Returns recent completed running activities stored locally in openRunner with distance,
     * average pace, Grade Adjusted Pace (GAP), heart rate, RPE, and training load.
     *
     * @param days Lookback window in days (defaults to 14 days when 0 or omitted; clamped to 1..365).
     * @return Recent completed running activities and aggregate mileage summary.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getRecentActivities(days: Int): RecentActivitiesResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.getRecentActivities(days)
        }

    /**
     * Validates an OpenRunnerPlanV1 JSON training plan (`schemaVersion: "1.0.0"`, `meta.title`,
     * and non-empty `weeks`) and queues it in openRunner's AI Coach Inbox / Plan banner so the
     * runner can inspect and activate it.
     *
     * @param planJson Complete OpenRunnerPlanV1 JSON string.
     * @param autoActivate True if the runner requested activating this plan immediately upon review.
     * @return Confirmation with staged proposal ID or validation error details.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun importTrainingPlanJson(
        planJson: String,
        autoActivate: Boolean,
    ): PlanActionResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.importTrainingPlanJson(planJson, autoActivate)
        }

    /**
     * Validates an OpenRunnerPatchV1 JSON adjustment (`schemaVersion: "1.0.0"`, optional `planId`,
     * `rationale`, and non-empty `operations` such as `swap_variant`, `reschedule`, `set_status`,
     * `scale_week_volume`, or `replace_workout`). If the runner enabled direct apply in Settings
     * and all operations are simple workout mutations, applies them directly in SQLite and logs an
     * applied proposal; otherwise stages a pending proposal for Diff review inside openRunner.
     *
     * @param patchJson Complete OpenRunnerPatchV1 JSON string.
     * @return Confirmation indicating whether adjustments were applied directly or staged for review.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun applyPlanAdjustment(patchJson: String): PlanActionResponse =
        withContext(Dispatchers.IO) {
            sqliteBridge.applyPlanAdjustment(patchJson)
        }
}
