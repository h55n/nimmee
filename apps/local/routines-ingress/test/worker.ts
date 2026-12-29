import { open, sign } from './fixture.ts'

const [, , path, mode = 'admit'] = process.argv
if (!path) throw Error('Missing proof database')
const { db, ingress } = open(path)
if (mode === 'before-commit') {
  db.function('exit_test_worker', () => process.exit(73))
  db.exec(`CREATE TEMP TRIGGER exit_before_pending BEFORE INSERT ON routine_ingress_pending
    BEGIN SELECT exit_test_worker(); END`)
}
const outcome = ingress.admit(sign())
if (mode === 'after-commit' && outcome.status === 'accepted') process.exit(74)
process.stdout.write(JSON.stringify(outcome))
db.close()
