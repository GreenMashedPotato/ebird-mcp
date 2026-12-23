import { z } from "zod";
/** Region, location, and checklist identifiers get a conservative path-safe shape. */
export declare const identifierSchema: z.ZodString;
export declare const speciesCodeSchema: z.ZodString;
export declare const localeSchema: z.ZodString;
export declare const categorySchema: z.ZodString;
export declare const backSchema: z.ZodOptional<z.ZodNumber>;
export declare const hotspotSchema: z.ZodOptional<z.ZodBoolean>;
export declare const includeProvisionalSchema: z.ZodOptional<z.ZodBoolean>;
export declare const sppLocaleSchema: z.ZodOptional<z.ZodString>;
export declare const detailSchema: z.ZodOptional<z.ZodEnum<{
    simple: "simple";
    full: "full";
}>>;
export declare const latitudeSchema: z.ZodNumber;
export declare const longitudeSchema: z.ZodNumber;
export declare function observationLimitSchema(maximum: number, defaultValue: number): z.ZodDefault<z.ZodNumber>;
export declare const currentYear: number;
export declare const yearSchema: z.ZodNumber;
export declare const monthSchema: z.ZodNumber;
export declare const daySchema: z.ZodNumber;
export interface CalendarDateFields {
    year: number;
    month: number;
    day: number;
}
/** Validate the combination, not just each field's individual range. */
export declare function isRealCalendarDate({ year, month, day }: CalendarDateFields): boolean;
/**
 * Build a date-bearing tool schema. `z.object(...).superRefine` still gives the
 * SDK a Zod object schema it can translate to JSON Schema and validate with.
 */
export declare function withCalendarDate<T extends z.ZodRawShape>(shape: T): z.ZodObject<T & {
    year: z.ZodNumber;
    month: z.ZodNumber;
    day: z.ZodNumber;
} extends infer T_1 ? { -readonly [P in keyof T_1]: T_1[P]; } : never, z.core.$strip>;
export declare const simpleChecklistLimitSchema: z.ZodDefault<z.ZodNumber>;
