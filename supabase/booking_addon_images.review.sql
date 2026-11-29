begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('booking-addon-images','booking-addon-images',true,3500000,array['image/jpeg','image/png','image/webp']);
commit;
