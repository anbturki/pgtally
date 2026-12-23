\getenv password METERING_DB_PASSWORD
create role metering login password :'password';
create database metering owner metering;
