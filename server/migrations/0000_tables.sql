CREATE TABLE "metering"."alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"customer" text NOT NULL,
	"meter" text NOT NULL,
	"period" text NOT NULL,
	"period_start" date NOT NULL,
	"limit" bigint NOT NULL,
	"threshold" integer NOT NULL,
	"used" numeric(38, 0) NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_failure" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp (3) with time zone,
	CONSTRAINT "alerts_once" UNIQUE("customer","meter","period","period_start","limit","threshold")
);
--> statement-breakpoint
CREATE TABLE "metering"."caps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"customer" text,
	"meter" text NOT NULL,
	"period" text NOT NULL,
	"limit" bigint,
	"stops" boolean NOT NULL,
	"alert_at" integer[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "caps_one_each" UNIQUE NULLS NOT DISTINCT("meter","customer","period")
);
--> statement-breakpoint
CREATE TABLE "metering"."events" (
	"customer" text NOT NULL,
	"id" text NOT NULL,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "metering"."events_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"meter" text NOT NULL,
	"quantity" bigint NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"key_id" uuid NOT NULL,
	"voided_at" timestamp (3) with time zone,
	CONSTRAINT "events_customer_id_pk" PRIMARY KEY("customer","id"),
	CONSTRAINT "events_position_unique" UNIQUE("position"),
	CONSTRAINT "events_quantity" CHECK ("metering"."events"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "metering"."keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"hash" "bytea" NOT NULL,
	"hint" text NOT NULL,
	"abilities" text[] NOT NULL,
	"customer" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "metering"."meters" (
	"name" text PRIMARY KEY NOT NULL,
	"unit" text NOT NULL,
	"description" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metering"."prices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"customer" text,
	"meter" text NOT NULL,
	"from_month" date NOT NULL,
	"currency" text NOT NULL,
	"per" bigint NOT NULL,
	"tiers" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prices_one_each" UNIQUE NULLS NOT DISTINCT("meter","customer","from_month"),
	CONSTRAINT "prices_per" CHECK ("metering"."prices"."per" > 0)
);
--> statement-breakpoint
CREATE TABLE "metering"."totals" (
	"period" text NOT NULL,
	"start" date NOT NULL,
	"customer" text NOT NULL,
	"meter" text NOT NULL,
	"quantity" numeric(38, 0) DEFAULT '0' NOT NULL,
	"events" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "totals_period_start_customer_meter_pk" PRIMARY KEY("period","start","customer","meter"),
	CONSTRAINT "totals_not_negative" CHECK ("metering"."totals"."quantity" >= 0 and "metering"."totals"."events" >= 0)
);
--> statement-breakpoint
ALTER TABLE "metering"."caps" ADD CONSTRAINT "caps_meter_meters_name_fk" FOREIGN KEY ("meter") REFERENCES "metering"."meters"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metering"."prices" ADD CONSTRAINT "prices_meter_meters_name_fk" FOREIGN KEY ("meter") REFERENCES "metering"."meters"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metering"."totals" ADD CONSTRAINT "totals_meter_meters_name_fk" FOREIGN KEY ("meter") REFERENCES "metering"."meters"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alerts_due" ON "metering"."alerts" USING btree ("next_attempt_at") WHERE "metering"."alerts"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "events_customer_position" ON "metering"."events" USING btree ("customer","position");--> statement-breakpoint
CREATE INDEX "totals_customer" ON "metering"."totals" USING btree ("customer","period","start");--> statement-breakpoint
CREATE INDEX "totals_meter" ON "metering"."totals" USING btree ("meter","period","start");