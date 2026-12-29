# openRunner JSON Schema (v1.0.0) & Prompt Specification

This specification defines the open, versioned JSON contracts used by **openRunner** for:
1. **`OpenRunnerPlanV1`**: Complete periodized running training plans with phases, weekly volume/TSS caps, A/B alternate workouts, structured step trees, and dual-mode pace/HR/RPE targets.
2. **`OpenRunnerPatchV1`**: Compact structured diffs for conversational AI schedule adjustments without regenerating an entire multi-month plan.
3. **LLM Prompt Templates**: English-first System Prompts engineered for reliable structured JSON output across Cloud APIs (OpenAI/Claude/Gemini), Local LLMs (Ollama/LM Studio), custom agents, and Android Gemini AppFunctions.

---

## 1. Schema Design Conventions

- **Canonical Internal Units**:
  - Distance: **meters** (`integer` or `number`, e.g., `1000` for 1 km, `400` for 400 m, `21098` for HM).
  - Duration: **seconds** (`integer`, e.g., `90` for 1 min 30 s, `1800` for 30 min).
  - Explicit Pace: **seconds per kilometer** (`integer`, e.g., `270` = `4:30 /km`, `330` = `5:30 /km`). *The app automatically displays `min/mi` when the user switches to Imperial units, and the client import preprocessor also accepts `"mm:ss"` strings and normalizes them to integer seconds.*
  - Dates: ISO-8601 date string (`YYYY-MM-DD`).
- **Dual-Mode Pace Resolution**:
  - Each step has a `target` object.
  - Set `paceZone` (`"E" | "M" | "T" | "I" | "R" | "RECOVERY"`) to let `openRunner` automatically expand concrete min/km or min/mi paces from the runner's VDOT / Threshold anchor.
  - Optionally set `paceRangeSecPerKm: [fastSec, slowSec]` (note: `fastSec <= slowSec`, e.g., `[240, 250]` = `4:00–4:10 /km`) to override with an exact absolute pace range.
- **Simple vs. Structured Workouts**:
  - A simple 10 km Easy Run only needs **one step** in `steps` (or even a single `simpleRun` shorthand normalized into 1 step on import).
  - Complex workouts (intervals, pyramids, cruise intervals, fartlek, progression, marathon-pace long runs) compose `step` and `repeat` nodes arbitrarily.

---

## 2. Formal JSON Schema: `OpenRunnerPlanV1` (Draft 2020-12)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://openrunner.dev/schemas/plan.v1.json",
  "title": "OpenRunnerPlanV1",
  "type": "object",
  "required": ["schemaVersion", "meta", "phases", "weeks"],
  "additionalProperties": false,
  "properties": {
    "schemaVersion": {
      "type": "string",
      "const": "1.0.0"
    },
    "meta": {
      "type": "object",
      "required": ["title", "startDate"],
      "additionalProperties": false,
      "properties": {
        "title": { "type": "string", "minLength": 1, "maxLength": 120 },
        "description": { "type": "string", "maxLength": 1000 },
        "author": { "type": "string", "maxLength": 100 },
        "startDate": { "type": "string", "format": "date" },
        "goalRace": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "name": { "type": "string" },
            "date": { "type": "string", "format": "date" },
            "distanceMeters": { "type": "number", "minimum": 100 },
            "targetTimeSec": { "type": "integer", "minimum": 10 }
          }
        },
        "paceSystem": {
          "type": "string",
          "enum": ["vdot", "threshold_pct", "custom"],
          "default": "vdot"
        },
        "pacePolicy": {
          "type": "string",
          "enum": ["dynamic", "locked"],
          "default": "dynamic"
        },
        "referenceVdot": { "type": "number", "minimum": 20, "maximum": 90 },
        "tags": {
          "type": "array",
          "items": { "type": "string" }
        }
      }
    },
    "phases": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "required": ["id", "name", "type", "startWeek", "endWeek"],
        "additionalProperties": false,
        "properties": {
          "id": { "type": "string", "pattern": "^[a-zA-Z0-9_-]+$" },
          "name": { "type": "string" },
          "type": {
            "type": "string",
            "enum": ["base", "build", "peak", "taper", "recovery"]
          },
          "startWeek": { "type": "integer", "minimum": 1 },
          "endWeek": { "type": "integer", "minimum": 1 },
          "focus": { "type": "string" }
        }
      }
    },
    "weeks": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "required": ["weekNumber", "phaseId", "workouts"],
        "additionalProperties": false,
        "properties": {
          "weekNumber": { "type": "integer", "minimum": 1 },
          "phaseId": { "type": "string" },
          "targetDistanceMeters": { "type": "number", "minimum": 0 },
          "maxDistanceMeters": { "type": "number", "minimum": 0 },
          "targetTss": { "type": "number", "minimum": 0 },
          "notes": { "type": "string" },
          "workouts": {
            "type": "array",
            "items": { "$ref": "#/$defs/PlannedWorkout" }
          }
        }
      }
    }
  },
  "$defs": {
    "WorkoutType": {
      "type": "string",
      "enum": [
        "easy",
        "recovery",
        "long",
        "tempo",
        "threshold",
        "interval",
        "repetition",
        "fartlek",
        "progression",
        "marathon_pace",
        "strides",
        "race",
        "cross_training",
        "rest"
      ]
    },
    "PaceZone": {
      "type": "string",
      "enum": ["RECOVERY", "E", "M", "T", "I", "R", "FREE"]
    },
    "HrZone": {
      "type": "string",
      "enum": ["Z1", "Z2", "Z3", "Z4", "Z5"]
    },
    "PlannedWorkout": {
      "type": "object",
      "required": ["id", "dayOfWeek", "type", "primary"],
      "additionalProperties": false,
      "properties": {
        "id": { "type": "string", "pattern": "^[a-zA-Z0-9_-]+$" },
        "dayOfWeek": {
          "type": "integer",
          "minimum": 1,
          "maximum": 7,
          "description": "ISO weekday: 1=Monday .. 7=Sunday"
        },
        "date": {
          "type": "string",
          "format": "date",
          "description": "Optional explicit date; auto-computed from plan.meta.startDate + weekNumber + dayOfWeek if omitted"
        },
        "type": { "$ref": "#/$defs/WorkoutType" },
        "estimatedTss": { "type": "number", "minimum": 0 },
        "primary": { "$ref": "#/$defs/WorkoutVariant" },
        "alternative": {
          "$ref": "#/$defs/WorkoutVariant",
          "description": "Optional Plan B fallback (e.g., bad weather, high fatigue, treadmill)"
        }
      }
    },
    "WorkoutVariant": {
      "type": "object",
      "required": ["title", "steps"],
      "additionalProperties": false,
      "properties": {
        "title": { "type": "string", "minLength": 1, "maxLength": 100 },
        "summary": { "type": "string", "maxLength": 500 },
        "surface": {
          "type": "string",
          "enum": ["road", "track", "trail", "treadmill", "any"],
          "default": "any"
        },
        "estimatedDistanceMeters": { "type": "number", "minimum": 0 },
        "estimatedDurationSec": { "type": "integer", "minimum": 0 },
        "steps": {
          "type": "array",
          "items": {
            "oneOf": [
              { "$ref": "#/$defs/AtomicStep" },
              { "$ref": "#/$defs/RepeatBlock" }
            ]
          }
        }
      }
    },
    "StepTarget": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "paceZone": { "$ref": "#/$defs/PaceZone" },
        "paceRangeSecPerKm": {
          "type": "array",
          "prefixItems": [
            { "type": "integer", "minimum": 120, "maximum": 900 },
            { "type": "integer", "minimum": 120, "maximum": 900 }
          ],
          "minItems": 2,
          "maxItems": 2,
          "description": "[fastestSecPerKm, slowestSecPerKm], overrides paceZone when present"
        },
        "hrZone": { "$ref": "#/$defs/HrZone" },
        "hrBpmRange": {
          "type": "array",
          "prefixItems": [
            { "type": "integer", "minimum": 60, "maximum": 230 },
            { "type": "integer", "minimum": 60, "maximum": 230 }
          ],
          "minItems": 2,
          "maxItems": 2
        },
        "rpeRange": {
          "type": "array",
          "prefixItems": [
            { "type": "integer", "minimum": 1, "maximum": 10 },
            { "type": "integer", "minimum": 1, "maximum": 10 }
          ],
          "minItems": 2,
          "maxItems": 2
        }
      }
    },
    "StepDuration": {
      "type": "object",
      "required": ["kind"],
      "additionalProperties": false,
      "properties": {
        "kind": {
          "type": "string",
          "enum": ["distance", "time", "lap_button"]
        },
        "meters": { "type": "number", "minimum": 10 },
        "seconds": { "type": "integer", "minimum": 5 }
      },
      "allOf": [
        {
          "if": { "properties": { "kind": { "const": "distance" } } },
          "then": { "required": ["meters"] }
        },
        {
          "if": { "properties": { "kind": { "const": "time" } } },
          "then": { "required": ["seconds"] }
        }
      ]
    },
    "AtomicStep": {
      "type": "object",
      "required": ["kind", "role", "duration"],
      "additionalProperties": false,
      "properties": {
        "kind": { "const": "step" },
        "role": {
          "type": "string",
          "enum": ["warmup", "work", "recovery", "rest", "cooldown", "strides"]
        },
        "label": { "type": "string", "maxLength": 80 },
        "duration": { "$ref": "#/$defs/StepDuration" },
        "target": { "$ref": "#/$defs/StepTarget" },
        "audioCue": {
          "type": "string",
          "maxLength": 120,
          "description": "Optional custom TTS cue spoken at step start"
        }
      }
    },
    "RepeatBlock": {
      "type": "object",
      "required": ["kind", "repeats", "steps"],
      "additionalProperties": false,
      "properties": {
        "kind": { "const": "repeat" },
        "label": { "type": "string", "maxLength": 80 },
        "repeats": { "type": "integer", "minimum": 2, "maximum": 50 },
        "steps": {
          "type": "array",
          "minItems": 1,
          "items": {
            "oneOf": [
              { "$ref": "#/$defs/AtomicStep" },
              { "$ref": "#/$defs/RepeatBlock" }
            ]
          }
        }
      }
    }
  }
}
```

---

## 3. Formal JSON Schema: `OpenRunnerPatchV1` (Conversational Diff Adjustments)

Used by the in-app AI coach and Android Gemini AppFunctions to adjust an active plan cleanly with a visual confirmation card:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://openrunner.dev/schemas/patch.v1.json",
  "title": "OpenRunnerPatchV1",
  "type": "object",
  "required": ["schemaVersion", "planId", "rationale", "operations"],
  "additionalProperties": false,
  "properties": {
    "schemaVersion": { "const": "1.0.0" },
    "planId": { "type": "string" },
    "rationale": { "type": "string", "maxLength": 500 },
    "operations": {
      "type": "array",
      "minItems": 1,
      "items": {
        "oneOf": [
          {
            "type": "object",
            "required": ["op", "workoutId", "newDate"],
            "additionalProperties": false,
            "properties": {
              "op": { "const": "reschedule" },
              "workoutId": { "type": "string" },
              "newDate": { "type": "string", "format": "date" }
            }
          },
          {
            "type": "object",
            "required": ["op", "workoutId", "variant"],
            "additionalProperties": false,
            "properties": {
              "op": { "const": "swap_variant" },
              "workoutId": { "type": "string" },
              "variant": { "enum": ["A", "B"] }
            }
          },
          {
            "type": "object",
            "required": ["op", "weekNumber", "scaleFactor"],
            "additionalProperties": false,
            "properties": {
              "op": { "const": "scale_week_volume" },
              "weekNumber": { "type": "integer", "minimum": 1 },
              "scaleFactor": { "type": "number", "minimum": 0.3, "maximum": 1.25 }
            }
          },
          {
            "type": "object",
            "required": ["op", "workoutId", "replacement"],
            "additionalProperties": false,
            "properties": {
              "op": { "const": "replace_workout" },
              "workoutId": { "type": "string" },
              "replacement": { "$ref": "https://openrunner.dev/schemas/plan.v1.json#/$defs/PlannedWorkout" }
            }
          },
          {
            "type": "object",
            "required": ["op", "workoutId", "status"],
            "additionalProperties": false,
            "properties": {
              "op": { "const": "set_status" },
              "workoutId": { "type": "string" },
              "status": { "enum": ["planned", "skipped"] }
            }
          }
        ]
      }
    }
  }
}
```

---

## 4. Concrete Example Plan (`OpenRunnerPlanV1`)

Below is a realistic Week 5 sample from a 12-week Half Marathon plan demonstrating:
- Periodization phases + weekly mileage cap + target TSS
- Single-step Easy Run shorthand
- Structured Track Interval workout with `repeat` block and relative `I` zone
- **Plan B alternative** (treadmill time-based tempo fallback)
- **Absolute pace override** inside a Marathon/HM-pace long run progression

```json
{
  "schemaVersion": "1.0.0",
  "meta": {
    "title": "12-Week Sub-1:35 Half Marathon Build",
    "description": "Polarized 5-day/week build with VDOT-based pacing and treadmill Plan B fallbacks.",
    "author": "AI Coach",
    "startDate": "2027-01-04",
    "goalRace": {
      "name": "Spring City Half Marathon",
      "date": "2027-03-28",
      "distanceMeters": 21097.5,
      "targetTimeSec": 5670
    },
    "paceSystem": "vdot",
    "pacePolicy": "dynamic",
    "referenceVdot": 48.5,
    "tags": ["half-marathon", "vdot", "5-days"]
  },
  "phases": [
    { "id": "base", "name": "Aerobic Base", "type": "base", "startWeek": 1, "endWeek": 4, "focus": "Build aerobic volume and strides" },
    { "id": "build", "name": "Threshold & VO2 Build", "type": "build", "startWeek": 5, "endWeek": 9, "focus": "Lactate threshold cruise intervals and HM-pace long runs" },
    { "id": "peak", "name": "Race-Specific Peak", "type": "peak", "startWeek": 10, "endWeek": 10, "focus": "Peak volume with HM pace simulation" },
    { "id": "taper", "name": "Taper & Race", "type": "taper", "startWeek": 11, "endWeek": 12, "focus": "Reduce volume 35-50% while keeping leg sharpness" }
  ],
  "weeks": [
    {
      "weekNumber": 5,
      "phaseId": "build",
      "targetDistanceMeters": 56000,
      "maxDistanceMeters": 60000,
      "targetTss": 365,
      "notes": "First key build week. Keep Tuesday easy so Thursday intervals are sharp.",
      "workouts": [
        {
          "id": "w05_d1",
          "dayOfWeek": 1,
          "type": "rest",
          "estimatedTss": 0,
          "primary": {
            "title": "Full Rest & Mobility",
            "summary": "No running. Optional 15 min hip/calf mobility.",
            "steps": []
          }
        },
        {
          "id": "w05_d2",
          "dayOfWeek": 2,
          "type": "easy",
          "estimatedTss": 52,
          "primary": {
            "title": "Easy Aerobic + 4x100m Strides",
            "estimatedDistanceMeters": 9400,
            "steps": [
              {
                "kind": "step",
                "role": "work",
                "label": "Easy Run",
                "duration": { "kind": "distance", "meters": 9000 },
                "target": { "paceZone": "E", "hrZone": "Z2", "rpeRange": [3, 4] }
              },
              {
                "kind": "repeat",
                "label": "Neuromuscular Strides",
                "repeats": 4,
                "steps": [
                  {
                    "kind": "step",
                    "role": "strides",
                    "label": "Fast Smooth Stride",
                    "duration": { "kind": "distance", "meters": 100 },
                    "target": { "paceZone": "R", "rpeRange": [7, 8] },
                    "audioCue": "Stride smoothly, stay relaxed"
                  },
                  {
                    "kind": "step",
                    "role": "recovery",
                    "label": "Walk/Jog Recovery",
                    "duration": { "kind": "time", "seconds": 60 },
                    "target": { "paceZone": "RECOVERY" }
                  }
                ]
              }
            ]
          }
        },
        {
          "id": "w05_d4",
          "dayOfWeek": 4,
          "type": "interval",
          "estimatedTss": 78,
          "primary": {
            "title": "5 x 1000m VO2max Intervals",
            "summary": "Track or flat road. Run controlled at I-pace, 400m easy jog recovery.",
            "surface": "track",
            "estimatedDistanceMeters": 11600,
            "steps": [
              {
                "kind": "step",
                "role": "warmup",
                "label": "Easy Warmup",
                "duration": { "kind": "distance", "meters": 2500 },
                "target": { "paceZone": "E", "hrZone": "Z2" }
              },
              {
                "kind": "repeat",
                "label": "Main VO2 Set",
                "repeats": 5,
                "steps": [
                  {
                    "kind": "step",
                    "role": "work",
                    "label": "1000m Interval",
                    "duration": { "kind": "distance", "meters": 1000 },
                    "target": { "paceZone": "I", "hrZone": "Z4", "rpeRange": [8, 9] },
                    "audioCue": "Interval start, lock into I pace"
                  },
                  {
                    "kind": "step",
                    "role": "recovery",
                    "label": "400m Jog Recovery",
                    "duration": { "kind": "distance", "meters": 400 },
                    "target": { "paceZone": "RECOVERY" }
                  }
                ]
              },
              {
                "kind": "step",
                "role": "cooldown",
                "label": "Easy Cooldown",
                "duration": { "kind": "distance", "meters": 2100 },
                "target": { "paceZone": "E" }
              }
            ]
          },
          "alternative": {
            "title": "Plan B: Treadmill Cruise Intervals (5 x 4 min @ T)",
            "summary": "Use on rainy days or elevated fatigue. Lower musculoskeletal stress than VO2 track reps.",
            "surface": "treadmill",
            "estimatedDurationSec": 3300,
            "steps": [
              {
                "kind": "step",
                "role": "warmup",
                "duration": { "kind": "time", "seconds": 900 },
                "target": { "paceZone": "E" }
              },
              {
                "kind": "repeat",
                "repeats": 5,
                "steps": [
                  {
                    "kind": "step",
                    "role": "work",
                    "label": "4 min Threshold",
                    "duration": { "kind": "time", "seconds": 240 },
                    "target": { "paceZone": "T", "rpeRange": [7, 8] }
                  },
                  {
                    "kind": "step",
                    "role": "recovery",
                    "duration": { "kind": "time", "seconds": 60 },
                    "target": { "paceZone": "RECOVERY" }
                  }
                ]
              },
              {
                "kind": "step",
                "role": "cooldown",
                "duration": { "kind": "time", "seconds": 900 },
                "target": { "paceZone": "E" }
              }
            ]
          }
        },
        {
          "id": "w05_d7",
          "dayOfWeek": 7,
          "type": "long",
          "estimatedTss": 115,
          "primary": {
            "title": "18K Long Run w/ Final 4K at Goal HM Pace",
            "summary": "Explicit absolute pace override on the closing 4K block (4:26-4:32 /km).",
            "estimatedDistanceMeters": 18000,
            "steps": [
              {
                "kind": "step",
                "role": "work",
                "label": "Steady Aerobic Base",
                "duration": { "kind": "distance", "meters": 14000 },
                "target": { "paceZone": "E", "hrZone": "Z2" }
              },
              {
                "kind": "step",
                "role": "work",
                "label": "Goal Half Marathon Pace Finish",
                "duration": { "kind": "distance", "meters": 4000 },
                "target": {
                  "paceZone": "M",
                  "paceRangeSecPerKm": [266, 272],
                  "hrZone": "Z3",
                  "rpeRange": [7, 8]
                },
                "audioCue": "Pick up to goal half marathon pace"
              }
            ]
          }
        }
      ]
    }
  ]
}
```

---

## 5. Built-In English-First Prompt Templates

### 5.1 Zero-Config External AI Copy-Paste Prompt (Single Shot)
Generated dynamically by `@openrunner/core/ai/promptBuilder.ts` when the user taps **"Copy Prompt for External AI"**:

```text
You are an elite endurance running coach generating a structured training plan for the openRunner app.

## Athlete Profile
- Preferred Display Units: {{unitSystem}}
- Current Fitness Anchor: VDOT {{vdot}} (Threshold Pace: {{tPace}})
- Training Load State: CTL (Fitness)={{ctl}}, ATL (Fatigue)={{atl}}, TSB (Form)={{tsb}}
- Personal Records: 5K={{pr5k}}, 10K={{pr10k}}, HM={{prHm}}, FM={{prFm}}
- Goal Race: {{goalRaceName}} ({{goalDistance}}) on {{goalDate}}, Target Time: {{goalTime}}
- Availability: {{daysPerWeek}} days/week, Long Run Day: {{longRunDay}}, Current Weekly Volume: {{currentWeeklyKm}} km
- Constraints / Injury History: {{notes}}

## Output Rules (CRITICAL)
1. Return ONLY a single valid JSON object matching `OpenRunnerPlanV1` (`schemaVersion: "1.0.0"`). No prose outside the JSON code block.
2. Use canonical units: distances in meters, durations in seconds, explicit paces in integer seconds per km (`[fastSecPerKm, slowSecPerKm]`).
3. Prefer relative `paceZone` (`"RECOVERY" | "E" | "M" | "T" | "I" | "R"`) so openRunner expands exact paces from the athlete's VDOT; only add `paceRangeSecPerKm` for race-specific pace overrides.
4. Include periodization `phases` (`base`, `build`, `peak`, `taper`), weekly `maxDistanceMeters` caps, `targetTss`, and provide a Plan B `alternative` (e.g., treadmill or lower-impact fallback) on every key quality workout (`interval`, `threshold`, `tempo`, `long`).
5. Use `repeat` blocks for intervals/strides and include warmup/cooldown steps on quality sessions.

## Target JSON Schema (Compact Reference)
{{compactSchemaV1}}
```

### 5.2 In-App Coach Two-Stage Prompts (Prevents JSON Truncation)
- **Stage 1 (`macro_outline`)**: Outputs only `{ meta, phases, weekOutlines: [{ weekNumber, phaseId, targetDistanceMeters, maxDistanceMeters, targetTss, keySessionsSummary }] }`. Rendered immediately as a periodization chart for user approval/tweaks.
- **Stage 2 (`expand_weeks`)**: Iterates in batches of 2–4 weeks, passing the approved macro outline + previous week's Sunday long run (to prevent back-to-back hard days across week boundaries) and validating each batch strictly against `OpenRunnerPlanV1.weeks`.
- **Conversational Adjustment (`patch_mode`)**: Passes the active week + adjacent week summaries + recent completed run compliance/RPE and instructs the model to emit only an `OpenRunnerPatchV1` object for preview & confirmation.
