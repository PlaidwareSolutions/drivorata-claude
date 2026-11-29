CREATE TABLE "form_generations" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"enrollment_id" integer NOT NULL,
	"template_ids" jsonb NOT NULL,
	"template_names" jsonb NOT NULL,
	"generated_by" varchar NOT NULL,
	"signed_file_url" varchar,
	"signed_uploaded_at" timestamp,
	"signed_uploaded_by" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"description" text,
	"file_url" varchar NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"package_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"journey_step" varchar(60),
	"active" boolean DEFAULT true NOT NULL,
	"created_by" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "form_generations" ADD CONSTRAINT "form_generations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_generations" ADD CONSTRAINT "form_generations_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_templates" ADD CONSTRAINT "form_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_generations_enrollment" ON "form_generations" USING btree ("tenant_id","enrollment_id");--> statement-breakpoint
CREATE INDEX "form_templates_tenant" ON "form_templates" USING btree ("tenant_id");