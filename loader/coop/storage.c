// OPFS for coop threads: storage.lib.js has the design. WasmFS's OPFS backend calls these two synchronously on its proxy
// thread, where a worker reads and writes the file on the spot. Here that thread is a coroutine on the main thread, and it
// waits for the storage worker.
#include "coop.h"

extern int coop_storage_read (int access, uint8_t *buf, uint32_t len, double pos, CoopOp *op);
extern int coop_storage_write (int access, const uint8_t *buf, uint32_t len, double pos, CoopOp *op);

int32_t
_wasmfs_opfs_read_access (int access, uint8_t *buf, uint32_t len, int64_t pos)
{
	CoopOp op = { 0, 0 };
	return coop_wait (coop_storage_read (access, buf, len, (double) pos, &op), &op);
}

int32_t
_wasmfs_opfs_write_access (int access, const uint8_t *buf, uint32_t len, int64_t pos)
{
	CoopOp op = { 0, 0 };
	return coop_wait (coop_storage_write (access, buf, len, (double) pos, &op), &op);
}

extern int coop_storage_flushed (CoopOp *op);

void
coop_storage_sync (void)
{
	CoopOp op = { 0, 0 };
	coop_wait (coop_storage_flushed (&op), &op);
}
