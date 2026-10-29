// The React Native entry point of @foodwaste/shared: everything index.ts
// exports except the zod schemas.
//
// Metro resolves `index.native.ts` ahead of `index.ts` for the mobile app and
// nothing else reads it (web and backend go through index.ts). Metro does no
// tree shaking, so `export * from './schemas'` put all of zod 4 in the mobile
// bundle - its 64 error-message locales included, ~580 KB with the schemas, 9%
// of the JS - and evaluated every schema at launch, while the app validates
// its forms with yup and used none of them.
//
// apps/mobile/tsconfig.json maps @foodwaste/shared to this file, so a mobile
// import of a schema is a type error, not an `undefined` at run time. If the
// app ever needs one, import it from '@foodwaste/shared/schemas' on purpose.
// constants/__tests__/no-validation-library.spec.ts walks this file's real
// import graph and fails if anything in it reaches zod.
export * from './core';
