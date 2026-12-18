-- Application role: subject to row-level security. Never granted BYPASSRLS.
CREATE ROLE tessera LOGIN PASSWORD 'tessera';
GRANT CONNECT ON DATABASE tessera TO tessera;
-- tessera_admin (the superuser created by the container) is the maintenance and migration role.
