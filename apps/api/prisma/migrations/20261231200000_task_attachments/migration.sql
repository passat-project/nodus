-- CreateTable: вложения карточки задачи (#495, expand-only)
CREATE TABLE "task_attachments" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "detached_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_attachments_task_id_sort_order_created_at_idx" ON "task_attachments"("task_id", "sort_order", "created_at");

-- CreateIndex
CREATE INDEX "task_attachments_file_id_idx" ON "task_attachments"("file_id");

-- CreateIndex
CREATE UNIQUE INDEX "task_attachments_task_id_file_id_key" ON "task_attachments"("task_id", "file_id");

-- AddForeignKey
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
