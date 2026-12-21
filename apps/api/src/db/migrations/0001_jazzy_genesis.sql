ALTER TABLE "dishes" DROP CONSTRAINT "spice_range";--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "spice_range" CHECK ("dishes"."spice_level" between 0 and 5);