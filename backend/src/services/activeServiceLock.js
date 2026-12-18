async function lockActiveService(serviceModel, serviceId, session) {
  return serviceModel
    .findOneAndUpdate(
      { _id: serviceId, isActive: true },
      { $inc: { queueRevision: 1 } },
      { new: true, session, timestamps: false },
    )
    .exec();
}

module.exports = lockActiveService;
