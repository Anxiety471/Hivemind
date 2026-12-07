package worker

import (
	"errors"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
)

// Handlers is every job type this binary can run. A process lists in Config.Tasks only
// the ones it was told to own (cmd/worker's -tasks), so a type with a Go handler is not
// claimed until its ownership has moved.
type Handlers struct {
	ForgetSecrets *ForgetSecrets
}

// Check refuses a handler set that would fail on its first job.
func (h Handlers) Check() error {
	f := h.ForgetSecrets
	if f == nil {
		return errors.New("worker: run.forget-secrets handler is not configured")
	}
	switch {
	case f.DB == nil:
		return errors.New("worker: run.forget-secrets needs a database")
	case f.Ring == nil:
		return errors.New("worker: run.forget-secrets needs the content key ring")
	case f.Vault == nil:
		return errors.New("worker: run.forget-secrets needs the secret store: it drops the run's stored secrets")
	case f.Events == nil:
		return errors.New("worker: run.forget-secrets needs the thread event publisher")
	case f.ExpireAfter <= 0:
		return errors.New("worker: run.forget-secrets needs the wait expiry")
	}
	return nil
}

// Tasks maps each task identifier this binary implements to its handler.
func (h Handlers) Tasks() map[string]graphile.TaskFunc {
	return map[string]graphile.TaskFunc{
		RunForgetSecretsTask: h.ForgetSecrets.Task,
	}
}

// Identifiers lists the task identifiers Tasks implements.
func (h Handlers) Identifiers() []string { return []string{RunForgetSecretsTask} }
