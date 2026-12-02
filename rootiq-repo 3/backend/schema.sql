create table if not exists users(id serial primary key,email text unique not null,pw_hash text not null,name text not null,farm text not null,
 lat double precision not null default 12.97,lon double precision not null default 77.59,mode text not null default 'auto' check(mode in('auto','manual')),created timestamptz default now());
create table if not exists zones(id serial primary key,user_id int references users(id) on delete cascade,name text not null,crop text not null,soil text not null,
 threshold int not null default 40 check(threshold between 5 and 90),target int not null default 60 check(target between 10 and 95),
 max_min int not null default 30 check(max_min between 1 and 60),flow_lpm real not null default 2,
 device_id text unique,key_hash text unique,pump_on boolean not null default false,pump_started timestamptz,pump_ends timestamptz);
create table if not exists readings(id bigserial primary key,zone_id int references zones(id) on delete cascade,ts timestamptz default now(),moisture real,valid boolean not null);
create index if not exists readings_zone_ts on readings(zone_id,ts desc);
create table if not exists irrigation_log(id bigserial primary key,zone_id int references zones(id) on delete cascade,started timestamptz,ended timestamptz,minutes real,litres_est real,mode text,reason text);
create table if not exists commands(id bigserial primary key,zone_id int references zones(id) on delete cascade,action text check(action in('ON','OFF')),minutes int,mode text default 'auto',reason text,status text default 'pending',created timestamptz default now());
create table if not exists device_health(zone_id int primary key references zones(id) on delete cascade,rssi int,uptime_s bigint,fw text,sensor_ok boolean,last_seen timestamptz default now());
create table if not exists notifications(id bigserial primary key,user_id int references users(id) on delete cascade,type text,msg text,read boolean default false,ts timestamptz default now());
