/**
 * The local docker-compose database (`docker-compose.yml`), used when
 * `DATABASE_URL` is not set. Named like production's Atlas database,
 * `toofreshtowaste`, so a local copy and production read the same.
 */
export const LOCAL_DATABASE_URL = 'mongodb://localhost:27017/toofreshtowaste';
