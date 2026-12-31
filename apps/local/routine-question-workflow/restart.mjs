import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createQuestionFixture} from './host.ts';
const actor={id:'fixture-owner',workspace:'fixture-workspace',task:'routine-task'};
const db=new DatabaseSync(process.argv[2]);
try{
 const f=createQuestionFixture(db),session=f.openSession(actor);
 const r=session.select(actor,'question-one');
 assert.equal(r.kind,'recorded');assert.equal(r.receipt.actor,actor.id);assert.equal(r.receipt.answer.kind,'choice');assert.equal(r.receipt.answer.choiceId,'morning');
 assert.equal(await session.confirm(),false);
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get().n,1);
 assert.equal(session.state().mode,'empty');
 console.log('Fresh process recovered original scoped receipt; no second submission.');
}finally{db.close();}
