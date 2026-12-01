CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "full_name" varchar(255) NOT NULL,
  "email" varchar(255) NOT NULL UNIQUE,
  "password" varchar(255) NOT NULL,
  "image_url" text,
  "role" varchar(50) NOT NULL DEFAULT 'USER',
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token" varchar(255) NOT NULL UNIQUE,
  "refresh_token_hash" varchar(64) UNIQUE,
  "previous_refresh_token_hash" varchar(64),
  "refresh_expires_at" timestamp,
  "expires_at" timestamp NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "resumes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "target_role" varchar(255),
  "template" varchar(100) NOT NULL DEFAULT 'modern',
  "accent_color" varchar(20) DEFAULT '#0284c7',
  "heading_font" varchar(80) DEFAULT 'Plus Jakarta Sans',
  "body_font" varchar(80) DEFAULT 'Plus Jakarta Sans',
  "photo_url" text,
  "professional_summary" text,
  "ats_score" double precision,
  "experience_level" varchar(20),
  "experience_level_confirmed_at" timestamp,
  "ats_analysis" jsonb,
  "canonical_resume" jsonb,
  "custom_sections" jsonb DEFAULT '[]'::jsonb,
  "section_order" jsonb DEFAULT '[]'::jsonb,
  "hidden_sections" jsonb DEFAULT '[]'::jsonb,
  "section_titles" jsonb DEFAULT '{}'::jsonb,
  "theme" jsonb,
  "completion_percentage" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  "deleted_at" timestamp
);

CREATE TABLE IF NOT EXISTS "personal_information" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL UNIQUE REFERENCES "resumes"("id") ON DELETE CASCADE,
  "full_name" varchar(255),
  "professional_title" varchar(255),
  "email" varchar(255),
  "phone" varchar(50),
  "location" varchar(255),
  "linkedin" varchar(500),
  "github" varchar(500),
  "portfolio" varchar(500),
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "experiences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "job_title" varchar(255) NOT NULL,
  "company" varchar(255) NOT NULL,
  "location" varchar(255),
  "start_date" timestamp,
  "end_date" timestamp,
  "currently_working" boolean NOT NULL DEFAULT false,
  "description" text,
  "bullet_points" jsonb DEFAULT '[]'::jsonb,
  "employment_type" varchar(50),
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "education" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "degree" varchar(255) NOT NULL,
  "field_of_study" varchar(255),
  "institution" varchar(255) NOT NULL,
  "location" varchar(255),
  "start_date" timestamp,
  "end_date" timestamp,
  "gpa" varchar(50),
  "relevant_coursework" text,
  "honors" text,
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "skills" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "category" varchar(100) NOT NULL DEFAULT 'miscellaneous',
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "projects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "description" text,
  "technologies" text,
  "bullet_points" jsonb DEFAULT '[]'::jsonb,
  "project_url" varchar(500),
  "github_url" varchar(500),
  "project_date" timestamp,
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "certifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "issuer" varchar(255),
  "issue_date" timestamp,
  "expiration_date" timestamp,
  "credential_id" varchar(255),
  "credential_url" varchar(500),
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "achievements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "type" varchar(100) NOT NULL DEFAULT 'other',
  "title" varchar(255) NOT NULL,
  "organization" varchar(255),
  "achievement_date" timestamp,
  "description" text,
  "display_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "resume_section_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL UNIQUE REFERENCES "resumes"("id") ON DELETE CASCADE,
  "languages_enabled" boolean NOT NULL DEFAULT false,
  "volunteer_experience_enabled" boolean NOT NULL DEFAULT false,
  "internships_enabled" boolean NOT NULL DEFAULT false,
  "publications_enabled" boolean NOT NULL DEFAULT false,
  "interests_enabled" boolean NOT NULL DEFAULT false,
  "extracurricular_activities_enabled" boolean NOT NULL DEFAULT false,
  "references_enabled" boolean NOT NULL DEFAULT false,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "resume_uploads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "original_name" varchar(255) NOT NULL,
  "mime_type" varchar(120) NOT NULL,
  "file_size" integer NOT NULL,
  "status" varchar(50) NOT NULL DEFAULT 'complete',
  "extracted_text" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "resume_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "version_number" integer NOT NULL DEFAULT 1,
  "label" varchar(255) NOT NULL,
  "change_description" text NOT NULL DEFAULT '',
  "snapshot" text NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "chat_conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid REFERENCES "resumes"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "title" varchar(255) NOT NULL DEFAULT 'New Conversation',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "ai_chat_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "conversation_id" uuid NOT NULL REFERENCES "chat_conversations"("id") ON DELETE CASCADE,
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" varchar(20) NOT NULL,
  "message" text NOT NULL,
  "metadata" jsonb,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "ai_resume_proposals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "conversation_id" uuid REFERENCES "chat_conversations"("id") ON DELETE SET NULL,
  "section" varchar(80) NOT NULL,
  "operation" varchar(30) NOT NULL,
  "target_id" varchar(120),
  "before_data" jsonb,
  "proposed_changes" jsonb NOT NULL,
  "explanation" text NOT NULL,
  "status" varchar(30) NOT NULL DEFAULT 'pending',
  "base_version" varchar(64) NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "job_descriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "title" text,
  "content" text NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "job_matches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resume_id" uuid NOT NULL REFERENCES "resumes"("id") ON DELETE CASCADE,
  "job_description_id" uuid NOT NULL REFERENCES "job_descriptions"("id") ON DELETE CASCADE,
  "overall_match_score" double precision NOT NULL,
  "matching_skills" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "missing_skills" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "suggestions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp NOT NULL DEFAULT now()
);
