import {drizzle} from 'drizzle-orm/libsql';
import {database} from '../lib/netlify-db';
import * as schema from './schema';
export function getDb(){return drizzle(database().client,{schema})}
