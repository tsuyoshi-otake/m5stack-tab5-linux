#!/bin/sh
# Reconstruct the classifier from 0090 and apply the real system-mark hunk.
set -eu
patches=$(cd linux/kernel-patches && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
mkdir mm
pool=mm/nommu_userspace_pool.c
awk '
  /^@@ / { copy = ($3 ~ /^\+56,/); if (copy) for (i=1;i<56;i++) print ""; next }
  copy && /^[ +]/ {print substr($0,2)}
' "$patches/0090-nommu-user-reserve.patch" > "$pool"
sed -n '/^diff --git a\/mm\/nommu_userspace_pool.c/,$p' \
	"$patches/0091-nommu-user-sysmark.patch" | patch -p1 --batch --fuzz=0
cat > check.c <<'EOF'
#include <assert.h>
#include <stdbool.h>
#include <string.h>
#define PF_KTHREAD 1
#define PF_SYSTEM_WORK 2
#define TASK_COMM_LEN 16
struct task_struct { int flags; const char *name; struct task_struct *real_parent; };
struct tty_struct { const char *name; };
static struct tty_struct terminal;
static struct task_struct task, parent;
#define current (&task)
#define get_current_tty() (terminal.name ? &terminal : NULL)
#define tty_kref_put(t) ((void)(t))
#define rcu_read_lock() ((void)0)
#define rcu_read_unlock() ((void)0)
#define rcu_dereference(x) (x)
#define get_task_comm(buf,p) strcpy(buf,(p)->name)
EOF
sed -n '/^static bool nommu_task_is_user(void)/,/^}/p' "$pool" >> check.c
cat >> check.c <<'EOF'
int main(void)
{
	parent = (struct task_struct){0, "init", &parent};
	task = (struct task_struct){0, "sh", &parent};
	assert(!nommu_task_is_user());
	terminal.name = "tty10";
	assert(!nommu_task_is_user());
	terminal.name = "ttyGS1";
	assert(nommu_task_is_user());
	terminal.name = "tty1";
	assert(nommu_task_is_user());
	task.flags = PF_KTHREAD;
	assert(!nommu_task_is_user());
	task.flags = PF_SYSTEM_WORK;
	assert(!nommu_task_is_user());
	terminal.name = NULL;
	parent.name = "dropbear";
	assert(!nommu_task_is_user());
	task.flags = 0;
	assert(nommu_task_is_user());
	return 0;
}
EOF
"${CC:-cc}" -std=c11 -Wall -Wextra -Werror check.c -o check
./check
echo "PASS: NOMMU console and SSH classification"
