import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "hevy";

const setTypes = ["warmup", "normal", "failure", "dropset"];
const muscleGroups = [
  "abdominals",
  "shoulders",
  "biceps",
  "triceps",
  "forearms",
  "quadriceps",
  "hamstrings",
  "calves",
  "glutes",
  "abductors",
  "adductors",
  "lats",
  "upper_back",
  "traps",
  "lower_back",
  "chest",
  "cardio",
  "neck",
  "full_body",
  "other",
];
const equipmentCategories = [
  "none",
  "barbell",
  "dumbbell",
  "kettlebell",
  "machine",
  "plate",
  "resistance_band",
  "suspension",
  "other",
];
const exerciseTypes = [
  "weight_reps",
  "reps_only",
  "bodyweight_reps",
  "bodyweight_assisted_reps",
  "duration",
  "weight_duration",
  "distance_duration",
  "short_distance_weight",
];

const page = s.integer("1-based page number; defaults to 1.", { minimum: 1 });
const smallPageSize = s.integer("Items per page; defaults to 10, maximum 10.", { minimum: 1, maximum: 10 });
const paginationInput = (description: string) =>
  s.object(description, { page, pageSize: smallPageSize }, { optional: ["page", "pageSize"] });
const emptyInput = (description: string) => s.object(description, {}, { optional: [] });

const workoutId = s.nonEmptyString("The Hevy workout ID.");
const routineId = s.nonEmptyString("The Hevy routine ID.");
const exerciseTemplateId = s.nonEmptyString("The exercise template ID, such as D04AC939.");
const measurementDate = s.date("The calendar date of the body measurement entry, such as 2024-01-15.");

const setFields = {
  type: s.stringEnum("The set type.", setTypes),
  weight_kg: s.nullableNumber("Weight in kilograms."),
  reps: s.nullableInteger("Number of repetitions."),
  distance_meters: s.nullableInteger("Distance in meters."),
  duration_seconds: s.nullableInteger("Duration in seconds."),
  custom_metric: s.nullableNumber("Custom metric, currently steps or floors for stair machine exercises."),
};
const setOptional = Object.keys(setFields).filter((key) => key !== "type");

const workoutInput = s.object(
  "The workout to save.",
  {
    title: s.nonEmptyString("The workout title."),
    description: s.nullableString("The workout description."),
    start_time: s.dateTime("When the workout started, as an ISO 8601 timestamp."),
    end_time: s.dateTime("When the workout ended, as an ISO 8601 timestamp."),
    is_private: s.boolean("Whether the workout is hidden from followers; defaults to false."),
    exercises: s.array(
      "Exercises performed, in order.",
      s.object(
        "A performed exercise.",
        {
          exercise_template_id: exerciseTemplateId,
          superset_id: s.nullableInteger("Superset number shared by exercises performed together, or null."),
          notes: s.nullableString("Notes for the exercise."),
          sets: s.array(
            "Sets performed, in order.",
            s.object(
              "A performed set.",
              {
                ...setFields,
                rpe: s.withEnum(s.nullableNumber("Rating of perceived exertion: 6, 7, 7.5, 8, 8.5, 9, 9.5, or 10."), [
                  null,
                  6,
                  7,
                  7.5,
                  8,
                  8.5,
                  9,
                  9.5,
                  10,
                ]),
              },
              { optional: [...setOptional, "rpe"] },
            ),
          ),
        },
        { optional: ["superset_id", "notes"] },
      ),
    ),
  },
  { optional: ["description", "is_private"] },
);

const routineInput = s.object(
  "The routine to save. Updating a routine replaces its exercises with the given list.",
  {
    title: s.nonEmptyString("The routine title."),
    folder_id: s.nullableInteger("Routine folder ID, or null for the default My Routines folder."),
    notes: s.nullableString("Notes for the routine."),
    exercises: s.array(
      "Planned exercises, in order.",
      s.object(
        "A planned exercise.",
        {
          exercise_template_id: exerciseTemplateId,
          superset_id: s.nullableInteger("Superset number shared by exercises performed together, or null."),
          rest_seconds: s.nullableInteger("Rest time between sets in seconds."),
          notes: s.nullableString("Notes for the exercise."),
          sets: s.array(
            "Planned sets, in order.",
            s.object(
              "A planned set.",
              {
                ...setFields,
                rep_range: s.nullable(
                  s.object(
                    "Target repetition range.",
                    {
                      start: s.nullableNumber("Lowest target repetition count."),
                      end: s.nullableNumber("Highest target repetition count."),
                    },
                    { optional: ["start", "end"] },
                  ),
                ),
              },
              { optional: [...setOptional, "rep_range"] },
            ),
          ),
        },
        { optional: ["superset_id", "rest_seconds", "notes"] },
      ),
    ),
  },
  { optional: ["folder_id", "notes"] },
);

const measurementFields: Record<string, JsonSchema> = {
  weight_kg: s.nullableNumber("Body weight in kilograms."),
  lean_mass_kg: s.nullableNumber("Lean body mass in kilograms."),
  fat_percent: s.nullableNumber("Body fat percentage."),
  neck_cm: s.nullableNumber("Neck circumference in centimeters."),
  shoulder_cm: s.nullableNumber("Shoulder circumference in centimeters."),
  chest_cm: s.nullableNumber("Chest circumference in centimeters."),
  left_bicep_cm: s.nullableNumber("Left bicep circumference in centimeters."),
  right_bicep_cm: s.nullableNumber("Right bicep circumference in centimeters."),
  left_forearm_cm: s.nullableNumber("Left forearm circumference in centimeters."),
  right_forearm_cm: s.nullableNumber("Right forearm circumference in centimeters."),
  abdomen: s.nullableNumber("Abdomen circumference in centimeters."),
  waist: s.nullableNumber("Waist circumference in centimeters."),
  hips: s.nullableNumber("Hip circumference in centimeters."),
  left_thigh: s.nullableNumber("Left thigh circumference in centimeters."),
  right_thigh: s.nullableNumber("Right thigh circumference in centimeters."),
  left_calf: s.nullableNumber("Left calf circumference in centimeters."),
  right_calf: s.nullableNumber("Right calf circumference in centimeters."),
};
const measurementInput = (description: string) =>
  s.object(description, { date: measurementDate, ...measurementFields }, { optional: Object.keys(measurementFields) });

// Hevy records carry fields beyond these; requiring the ID catches a response nested one level too deep.
const withId = { required: ["id"], additionalProperties: true };
const workoutOutput = s.object(
  "A Hevy workout.",
  {
    id: s.string("The workout ID."),
    title: s.string("The workout title."),
    routine_id: s.nullableString("The routine this workout was started from."),
    description: s.nullableString("The workout description."),
    start_time: s.string("When the workout started."),
    end_time: s.string("When the workout ended."),
    updated_at: s.string("When the workout was last updated."),
    created_at: s.string("When the workout was created."),
    media: s.array("Images and videos attached to the workout.", s.looseObject("A workout image or video.")),
    exercises: s.array("Exercises and their logged sets.", s.looseObject("A logged exercise with its sets.")),
  },
  withId,
);
const routineOutput = s.object(
  "A Hevy routine.",
  {
    id: s.string("The routine ID."),
    title: s.string("The routine title."),
    folder_id: s.nullableInteger("The routine folder ID."),
    updated_at: s.string("When the routine was last updated."),
    created_at: s.string("When the routine was created."),
    exercises: s.array("Planned exercises and their sets.", s.looseObject("A planned exercise with its sets.")),
  },
  withId,
);
const exerciseTemplateOutput = s.object(
  "A Hevy exercise template.",
  {
    id: s.string("The exercise template ID."),
    title: s.string("The exercise title."),
    type: s.string("How sets of this exercise are measured, such as weight_reps."),
    primary_muscle_group: s.string("The primary muscle group."),
    secondary_muscle_groups: s.stringArray("Secondary muscle groups."),
    equipment: s.string("The equipment category."),
    is_custom: s.boolean("Whether the user created this exercise."),
    thumbnail_url: s.nullableString("Thumbnail image URL."),
  },
  withId,
);
const routineFolderOutput = s.object(
  "A Hevy routine folder.",
  {
    id: s.integer("The routine folder ID."),
    index: s.integer("The folder's position in the folder list."),
    title: s.string("The folder title."),
    updated_at: s.string("When the folder was last updated."),
    created_at: s.string("When the folder was created."),
  },
  withId,
);
const bodyMeasurementOutput = s.looseObject("A Hevy body measurement entry.", {
  date: s.string("The calendar date of the entry."),
  ...measurementFields,
  picture_url: s.nullableString("Progress picture URL."),
});

const pageOutput = (description: string, field: string, item: JsonSchema) =>
  s.looseObject(description, {
    page: s.integer("The current page number."),
    page_count: s.integer("The total number of pages."),
    [field]: s.array(`The ${field.replaceAll("_", " ")} on this page.`, item),
  });

export const hevyActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_user_info",
    operationType: "read",
    requiredScopes: [],
    description: "Get the Hevy account's profile, preferred units, and Pro subscription status.",
    inputSchema: emptyInput("No input is required."),
    outputSchema: s.requiredObject("The Hevy account profile.", {
      user: s.looseObject("The authenticated Hevy user.", {
        id: s.string("The user ID."),
        username: s.string("The username."),
        name: s.string("The display name."),
        url: s.string("The public profile URL."),
        weight_unit: s.string("Preferred weight unit: kg or lbs."),
        distance_unit: s.string("Preferred distance unit: kilometers or miles."),
        is_pro: s.boolean("Whether the user has an active Hevy Pro subscription."),
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "list_workouts",
    operationType: "read",
    requiredScopes: [],
    description: "List logged workouts, newest first, with their exercises and sets.",
    inputSchema: paginationInput("Workout listing parameters."),
    outputSchema: pageOutput("One page of workouts.", "workouts", workoutOutput),
  }),
  defineProviderAction(service, {
    name: "get_workout_count",
    operationType: "read",
    requiredScopes: [],
    description: "Get the total number of workouts logged on the account.",
    inputSchema: emptyInput("No input is required."),
    outputSchema: s.requiredObject("The workout count.", {
      workout_count: s.nonNegativeInteger("Total workouts on the account."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_workout_events",
    operationType: "read",
    requiredScopes: [],
    description:
      "List workouts updated or deleted since a timestamp, newest first, to keep a local copy of the workout log in sync.",
    inputSchema: s.object(
      "Workout event listing parameters.",
      {
        since: s.dateTime("Only return events after this ISO 8601 timestamp; defaults to 1970-01-01T00:00:00Z."),
        page,
        pageSize: smallPageSize,
      },
      { optional: ["since", "page", "pageSize"] },
    ),
    outputSchema: pageOutput(
      "One page of workout events.",
      "events",
      s.looseObject("An updated event carrying the workout, or a deleted event carrying the workout ID.", {
        type: s.stringEnum("The event type.", ["updated", "deleted"]),
        workout: workoutOutput,
        id: s.string("The deleted workout ID."),
        deleted_at: s.string("When the workout was deleted."),
      }),
    ),
  }),
  defineProviderAction(service, {
    name: "get_workout",
    operationType: "read",
    requiredScopes: [],
    description: "Get one workout with its exercises, sets, and media.",
    inputSchema: s.requiredObject("Workout lookup parameters.", { workoutId }),
    outputSchema: s.requiredObject("The workout.", { workout: workoutOutput }),
  }),
  defineProviderAction(service, {
    name: "create_workout",
    operationType: "write",
    requiredScopes: [],
    description: "Log a completed workout with its exercises and sets. Weights are always in kilograms.",
    inputSchema: s.requiredObject("Workout creation parameters.", { workout: workoutInput }),
    outputSchema: s.requiredObject("The created workout.", { workout: workoutOutput }),
  }),
  defineProviderAction(service, {
    name: "update_workout",
    operationType: "write",
    requiredScopes: [],
    description: "Replace a logged workout's details, exercises, and sets.",
    inputSchema: s.requiredObject("Workout update parameters.", { workoutId, workout: workoutInput }),
    outputSchema: s.requiredObject("The updated workout.", { workout: workoutOutput }),
  }),
  defineProviderAction(service, {
    name: "list_routines",
    operationType: "read",
    requiredScopes: [],
    description: "List saved workout routines with their planned exercises and sets.",
    inputSchema: paginationInput("Routine listing parameters."),
    outputSchema: pageOutput("One page of routines.", "routines", routineOutput),
  }),
  defineProviderAction(service, {
    name: "get_routine",
    operationType: "read",
    requiredScopes: [],
    description: "Get one routine with its planned exercises and sets.",
    inputSchema: s.requiredObject("Routine lookup parameters.", { routineId }),
    outputSchema: s.requiredObject("The routine.", { routine: routineOutput }),
  }),
  defineProviderAction(service, {
    name: "create_routine",
    operationType: "write",
    requiredScopes: [],
    description: "Create a workout routine. Hevy limits the number of routines on free accounts.",
    inputSchema: s.requiredObject("Routine creation parameters.", { routine: routineInput }),
    outputSchema: s.requiredObject("The created routine.", { routine: routineOutput }),
  }),
  defineProviderAction(service, {
    name: "update_routine",
    operationType: "write",
    requiredScopes: [],
    description: "Replace a routine's title, notes, folder, and planned exercises.",
    inputSchema: s.requiredObject("Routine update parameters.", { routineId, routine: routineInput }),
    outputSchema: s.requiredObject("The updated routine.", { routine: routineOutput }),
  }),
  defineProviderAction(service, {
    name: "list_exercise_templates",
    operationType: "read",
    requiredScopes: [],
    description:
      "List built-in and custom exercises available on the account, to find the exercise template IDs workouts and routines need.",
    inputSchema: s.object(
      "Exercise template listing parameters.",
      { page, pageSize: s.integer("Items per page; defaults to 100, maximum 100.", { minimum: 1, maximum: 100 }) },
      { optional: ["page", "pageSize"] },
    ),
    outputSchema: pageOutput("One page of exercise templates.", "exercise_templates", exerciseTemplateOutput),
  }),
  defineProviderAction(service, {
    name: "get_exercise_template",
    operationType: "read",
    requiredScopes: [],
    description: "Get one exercise template by ID.",
    inputSchema: s.requiredObject("Exercise template lookup parameters.", { exerciseTemplateId }),
    outputSchema: s.requiredObject("The exercise template.", { exercise_template: exerciseTemplateOutput }),
  }),
  defineProviderAction(service, {
    name: "create_exercise_template",
    operationType: "write",
    requiredScopes: [],
    description: "Create a custom exercise. Hevy limits the number of custom exercises per account.",
    inputSchema: s.requiredObject("Custom exercise creation parameters.", {
      exercise: s.object(
        "The custom exercise to create.",
        {
          title: s.nonEmptyString("The exercise title."),
          exercise_type: s.stringEnum("How sets of this exercise are measured.", exerciseTypes),
          equipment_category: s.stringEnum("The equipment the exercise uses.", equipmentCategories),
          muscle_group: s.stringEnum("The primary muscle group.", muscleGroups),
          other_muscles: s.array("Secondary muscle groups.", s.stringEnum("A muscle group.", muscleGroups)),
        },
        { optional: ["other_muscles"] },
      ),
    }),
    outputSchema: s.requiredObject("The created exercise template.", {
      id: s.string("The new exercise template ID."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_exercise_history",
    operationType: "read",
    requiredScopes: [],
    description: "List every logged set of one exercise across workouts, optionally within a date range.",
    inputSchema: s.object(
      "Exercise history parameters.",
      {
        exerciseTemplateId,
        startDate: s.dateTime("Only include workouts that started at or after this ISO 8601 timestamp."),
        endDate: s.dateTime("Only include workouts that started at or before this ISO 8601 timestamp."),
      },
      { optional: ["startDate", "endDate"] },
    ),
    outputSchema: s.requiredObject("The exercise history.", {
      exercise_history: s.array(
        "Logged sets of the exercise.",
        s.looseObject("A logged set with the workout it belongs to.", {
          workout_id: s.string("The workout ID."),
          workout_title: s.string("The workout title."),
          workout_start_time: s.string("When the workout started."),
          workout_end_time: s.string("When the workout ended."),
          exercise_template_id: s.string("The exercise template ID."),
          set_type: s.string("The set type."),
          weight_kg: s.nullableNumber("Weight in kilograms."),
          reps: s.nullableInteger("Number of repetitions."),
          distance_meters: s.nullableNumber("Distance in meters."),
          duration_seconds: s.nullableNumber("Duration in seconds."),
          rpe: s.nullableNumber("Rating of perceived exertion."),
          custom_metric: s.nullableNumber("Custom metric."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_routine_folders",
    operationType: "read",
    requiredScopes: [],
    description: "List routine folders in display order.",
    inputSchema: paginationInput("Routine folder listing parameters."),
    outputSchema: pageOutput("One page of routine folders.", "routine_folders", routineFolderOutput),
  }),
  defineProviderAction(service, {
    name: "get_routine_folder",
    operationType: "read",
    requiredScopes: [],
    description: "Get one routine folder by ID.",
    inputSchema: s.requiredObject("Routine folder lookup parameters.", {
      folderId: s.positiveInteger("The routine folder ID."),
    }),
    outputSchema: s.requiredObject("The routine folder.", { routine_folder: routineFolderOutput }),
  }),
  defineProviderAction(service, {
    name: "create_routine_folder",
    operationType: "write",
    requiredScopes: [],
    description: "Create a routine folder. The new folder is placed first and existing folders shift down.",
    inputSchema: s.requiredObject("Routine folder creation parameters.", {
      title: s.nonEmptyString("The folder title."),
    }),
    outputSchema: s.requiredObject("The created routine folder.", { routine_folder: routineFolderOutput }),
  }),
  defineProviderAction(service, {
    name: "list_body_measurements",
    operationType: "read",
    requiredScopes: [],
    description: "List body measurement entries such as weight, body fat, and circumferences.",
    inputSchema: paginationInput("Body measurement listing parameters."),
    outputSchema: pageOutput("One page of body measurements.", "body_measurements", bodyMeasurementOutput),
  }),
  defineProviderAction(service, {
    name: "get_body_measurement",
    operationType: "read",
    requiredScopes: [],
    description: "Get the body measurement entry for one date.",
    inputSchema: s.requiredObject("Body measurement lookup parameters.", { date: measurementDate }),
    outputSchema: s.requiredObject("The body measurement entry.", { body_measurement: bodyMeasurementOutput }),
  }),
  defineProviderAction(service, {
    name: "create_body_measurement",
    operationType: "write",
    requiredScopes: [],
    description: "Record body measurements for a date. Fails when that date already has an entry.",
    inputSchema: measurementInput("Body measurement creation parameters."),
    outputSchema: s.requiredObject("The saved entry date.", { date: s.string("The date of the created entry.") }),
  }),
  defineProviderAction(service, {
    name: "update_body_measurement",
    operationType: "write",
    requiredScopes: [],
    description: "Replace the body measurement entry for a date. Omitted measurements are cleared.",
    inputSchema: measurementInput("Body measurement update parameters."),
    outputSchema: s.requiredObject("The saved entry date.", { date: s.string("The date of the updated entry.") }),
  }),
];
