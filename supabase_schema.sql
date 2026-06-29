-- Codec64 Supabase Database & Storage Schema
-- Paste this script into the Supabase SQL Editor to set up your backend.

-- 1. Create Profiles Table (extends auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
    display_name TEXT,
    avatar_url TEXT,
    storage_used BIGINT DEFAULT 0,
    storage_limit BIGINT DEFAULT 104857600, -- 100MB free tier
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Enable Row Level Security
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Profiles RLS Policies
CREATE POLICY "Allow public read access to profiles" 
    ON public.profiles FOR SELECT 
    USING (true);

CREATE POLICY "Allow users to update their own profile" 
    ON public.profiles FOR UPDATE 
    USING (auth.uid() = id);


-- 2. Create Saved Codes Table (metadata for carrier PNGs)
CREATE TABLE IF NOT EXISTS public.saved_codes (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_size INT NOT NULL,
    payload_type VARCHAR(10) NOT NULL,       -- 'image' or 'video'
    original_mime VARCHAR(100) NOT NULL,      -- e.g. 'image/png' or 'video/mp4'
    storage_path TEXT NOT NULL,               -- S3 path: 'carriers/{user_id}/{id}.png'
    is_encrypted BOOLEAN DEFAULT false,
    checksum VARCHAR(64),                     -- SHA-256 of original file for integrity
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Enable Row Level Security
ALTER TABLE public.saved_codes ENABLE ROW LEVEL SECURITY;

-- Saved Codes RLS Policies
CREATE POLICY "Allow users to view their own saved codes" 
    ON public.saved_codes FOR SELECT 
    USING (auth.uid() = user_id);

CREATE POLICY "Allow users to insert their own saved codes" 
    ON public.saved_codes FOR INSERT 
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Allow users to delete their own saved codes" 
    ON public.saved_codes FOR DELETE 
    USING (auth.uid() = user_id);

CREATE POLICY "Allow users to update their own saved codes" 
    ON public.saved_codes FOR UPDATE 
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);


-- 3. Automatic Profile Creation Trigger
-- Creates a public.profiles row automatically when a new user registers in auth.users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.profiles (id, display_name, avatar_url)
    VALUES (
        new.id,
        COALESCE(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
        COALESCE(new.raw_user_meta_data->>'avatar_url', 'https://api.dicebear.com/7.x/bottts/svg?seed=' || md5(new.email))
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Trigger binding
CREATE OR REPLACE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- 4. Automatic Storage Quota Tracker Trigger
-- Automatically updates the user's profiles.storage_used when files are added or deleted
CREATE OR REPLACE FUNCTION public.handle_update_storage()
RETURNS TRIGGER AS $$
BEGIN
    IF (TG_OP = 'INSERT') THEN
        UPDATE public.profiles
        SET storage_used = storage_used + NEW.file_size
        WHERE id = NEW.user_id;
        RETURN NEW;
    ELSIF (TG_OP = 'DELETE') THEN
        UPDATE public.profiles
        SET storage_used = GREATEST(0, storage_used - OLD.file_size)
        WHERE id = OLD.user_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Trigger binding
CREATE OR REPLACE TRIGGER on_saved_code_inserted_or_deleted
    AFTER INSERT OR DELETE ON public.saved_codes
    FOR EACH ROW EXECUTE FUNCTION public.handle_update_storage();


-- 5. Storage RLS Policies (For 'carriers' bucket)
-- Note: Make sure to create a private bucket named 'carriers' in the Supabase Storage dashboard first.
-- The following policies regulate access to the bucket.

-- Policy A: Allow authenticated users to upload files to their own folder
-- Path format: carriers/{user_id}/{filename}
CREATE POLICY "Allow users to upload carriers to their own folder"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'carriers' AND (storage.foldername(name))[1] = auth.uid()::text);

-- Policy B: Allow authenticated users to retrieve files from their own folder
CREATE POLICY "Allow users to read carriers from their own folder"
    ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'carriers' AND (storage.foldername(name))[1] = auth.uid()::text);

-- Policy C: Allow authenticated users to delete files from their own folder
CREATE POLICY "Allow users to delete carriers from their own folder"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'carriers' AND (storage.foldername(name))[1] = auth.uid()::text);
