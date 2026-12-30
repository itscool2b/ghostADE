-- The speed a chat runs at.

-- What the sender of a queued prompt said of its speed, as JSON. NULL leaves it to who sent it.
ALTER TABLE queued_prompts ADD COLUMN speed TEXT;
