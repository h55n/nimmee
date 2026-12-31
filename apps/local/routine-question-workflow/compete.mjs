import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createQuestionFixture} from './host.ts';
const actor={id:'fixture-owner',workspace:'fixture-workspace',task:'routine-task'};
const db=new DatabaseSync(process.argv[2]);
try {
 const s=createQuestionFixture(db).openSession(actor);
 assert.equal(s.select(actor,'question-one').kind,'pending');s.edit(process.argv[3]);assert(s.review());
 console.log('ready');
 await once(process.stdin,'data');
 process.stdin.pause();await s.confirm();console.log(s.state().mode);
}finally{db.close();}
