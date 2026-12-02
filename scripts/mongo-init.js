// ============================================
// MongoDB Initialization Script
// ============================================
//
// This script runs during MongoDB container initialization
// Creates the application database and user with proper permissions
//
// Credentials come from the environment, never from source. The container
// receives MONGO_APP_USERNAME / MONGO_APP_PASSWORD from docker-compose, which
// reads them from the repo-root .env (see .env.example). A missing value is a
// hard failure: inventing a default here is how `foodwaste_user` /
// `foodwaste_password` ended up committed, and a weak default that works is
// far more dangerous than a startup error that does not.
// ============================================

const appUsername = process.env.MONGO_APP_USERNAME;
const appPassword = process.env.MONGO_APP_PASSWORD;

if (!appUsername || !appPassword) {
  throw new Error(
    'mongo-init: MONGO_APP_USERNAME and MONGO_APP_PASSWORD must both be set. ' +
      'Copy .env.example to .env at the repository root and fill them in. ' +
      'Refusing to create a database user with a default password.',
  );
}

// The database docker-compose names (MONGO_INITDB_DATABASE), so the name lives in one place.
const appDatabase = process.env.MONGO_INITDB_DATABASE;

if (!appDatabase) {
  throw new Error('mongo-init: MONGO_INITDB_DATABASE must be set by docker-compose.');
}

db = db.getSiblingDB(appDatabase);

// Create application user
db.createUser({
  user: appUsername,
  pwd: appPassword,
  roles: [
    {
      role: 'readWrite',
      db: appDatabase,
    },
    {
      role: 'dbAdmin',
      db: appDatabase,
    },
  ],
});

// Create collections
db.createCollection('users');
db.createCollection('establishments');
db.createCollection('offers');
db.createCollection('orders');
db.createCollection('reviews');

// No indexes here: the schemas are the only source, built by `db:migrate`.

print('MongoDB initialization completed successfully');
