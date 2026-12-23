import { z } from "zod";
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const SPECIES_CODE_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})?$/;
const CATEGORY_PATTERN = /^[a-z]+(?:,[a-z]+)*$/;
/** Region, location, and checklist identifiers get a conservative path-safe shape. */
export const identifierSchema = z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(IDENTIFIER_PATTERN, "Use an eBird code containing only letters, digits, '_', '-', ':', or '.'.")
    .describe("An eBird region or location code, such as US, US-NY, US-NY-053, or L99381.");
export const speciesCodeSchema = z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(SPECIES_CODE_PATTERN, "Use an eBird species code such as barswa (lowercase, from ebird_taxonomy).")
    .describe("An eBird species code, such as barswa for Barn Swallow.");
export const localeSchema = z
    .string()
    .trim()
    .min(2)
    .max(12)
    .regex(LOCALE_PATTERN, "Use an eBird locale such as en, es, pt_BR, or zh.")
    .describe("eBird locale for common names, for example en, es, pt_BR, or zh.");
export const categorySchema = z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(CATEGORY_PATTERN, "Use lowercase eBird categories separated by commas, such as species,issf,form.")
    .describe("Taxonomic categories, optionally comma-separated: species, issf, form, spuh, slash, hybrid, domestic, intergrade.");
export const backSchema = z
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Days back to fetch, 1–30. eBird defaults to 14.");
export const hotspotSchema = z
    .boolean()
    .optional()
    .describe("Only include observations/checklists from hotspots (eBird default: false).");
export const includeProvisionalSchema = z
    .boolean()
    .optional()
    .describe("Include observations not yet reviewed (eBird default: false).");
export const sppLocaleSchema = localeSchema.optional().describe("Language for species common names.");
export const detailSchema = z
    .enum(["simple", "full"])
    .optional()
    .describe("Return the simple subset or all available observation fields.");
export const latitudeSchema = z
    .number()
    .refine(Number.isFinite, "Latitude must be a finite number.")
    .min(-90)
    .max(90)
    .describe("Latitude in decimal degrees, -90 to 90 (two decimal places recommended).");
export const longitudeSchema = z
    .number()
    .refine(Number.isFinite, "Longitude must be a finite number.")
    .min(-180)
    .max(180)
    .describe("Longitude in decimal degrees, -180 to 180 (two decimal places recommended).");
export function observationLimitSchema(maximum, defaultValue) {
    return z
        .number()
        .int()
        .min(1)
        .max(maximum)
        .default(defaultValue)
        .describe(`Maximum number of observations to return, 1–${maximum}. Defaults to ${defaultValue} to keep MCP responses bounded.`);
}
export const currentYear = new Date().getUTCFullYear();
export const yearSchema = z
    .number()
    .int()
    .min(1800)
    .max(currentYear)
    .describe(`Four-digit year, 1800 to ${currentYear}.`);
export const monthSchema = z.number().int().min(1).max(12).describe("Month, 1 to 12.");
export const daySchema = z.number().int().min(1).max(31).describe("Day of the month.");
/** Validate the combination, not just each field's individual range. */
export function isRealCalendarDate({ year, month, day }) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day))
        return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return (date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day);
}
/**
 * Build a date-bearing tool schema. `z.object(...).superRefine` still gives the
 * SDK a Zod object schema it can translate to JSON Schema and validate with.
 */
export function withCalendarDate(shape) {
    return z
        .object({ ...shape, year: yearSchema, month: monthSchema, day: daySchema })
        .superRefine((value, context) => {
        const dateValue = value;
        if (!isRealCalendarDate(dateValue)) {
            context.addIssue({
                code: "custom",
                path: ["day"],
                message: "year, month, and day must form a real calendar date",
            });
        }
    });
}
export const simpleChecklistLimitSchema = z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(10)
    .describe("Maximum number of checklists to return, 1–200. Defaults to 10, matching eBird.");
//# sourceMappingURL=schemas.js.map